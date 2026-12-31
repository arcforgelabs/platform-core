import { QueryCache, QueryClient } from '@tanstack/react-query'
import { ApiError, demo } from '@/lib/api'

// A 401 from the API means the sign-in ended. One reload sends the browser
// through the sign-in again: Cloudflare Access, or with the console's own
// sign-in (worker/signin.ts) the Worker's page check, which opens Keycloak. If the
// API still answers 401 after that reload, Access cannot help (for example
// an expired session or an Access fault): stop and show the signed-out page,
// or the page reloads without end.
const reloadedKey = 'console:reloaded-for-401'

export type SessionDeps = {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  reload: () => void
  showSignedOut: () => void
  // After 1 hour with no use (worker/session.ts): sign out.
  signOutIdle: () => void
}

// The console's query client (main.tsx builds it once per page load).
export function createQueryClient({
  storage,
  reload,
  showSignedOut,
  signOutIdle,
}: SessionDeps) {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) =>
          !(
            error instanceof ApiError && [401, 403, 404].includes(error.status)
          ) && failureCount < 3,
        refetchOnWindowFocus: import.meta.env.PROD,
        // The query cache owns demo edits until reload; fixtures only seed it.
        staleTime: demo ? Infinity : 10 * 1000,
        gcTime: demo ? Infinity : undefined,
      },
    },
    queryCache: new QueryCache({
      // Any answer from the API shows the session works again.
      onSuccess: () => storage.removeItem(reloadedKey),
      onError: (error) => {
        if (!(error instanceof ApiError && error.status === 401)) return
        if (error.reason === 'idle') return signOutIdle()
        if (storage.getItem(reloadedKey)) return showSignedOut()
        storage.setItem(reloadedKey, '1')
        reload()
      },
    }),
  })
}

// The page's use ticker (worker/session.ts). Each minute it asks the Worker
// how the session stands, and says whether the person used the page in that
// minute (a key, a click, a scroll, a touch). Only that moves the Worker's
// idle clock, so a page left open in a tab does not keep the session alive.
// Opening the page, and coming back to its tab, count as use and ask at
// once, so an ended session shows at once.
const TICK_MS = 60 * 1000
const USE_EVENTS = ['pointerdown', 'keydown', 'wheel', 'scroll', 'touchstart']

export function startUseTicker(
  signOutIdle: () => void,
  deps: {
    fetch?: typeof fetch
    target?: Pick<Window, 'addEventListener'>
    doc?: Pick<Document, 'addEventListener' | 'visibilityState'>
    now?: () => number
  } = {}
): () => void {
  const get = deps.fetch ?? ((...a) => fetch(...a))
  const target = deps.target ?? window
  const doc = deps.doc ?? document
  const now = deps.now ?? Date.now
  let usedAt = now()
  let sent = 0
  let done = false
  const mark = () => void (usedAt = now())
  async function tick() {
    if (done) return
    const use = usedAt > sent
    sent = now()
    const res = await get('/api/session', {
      credentials: 'same-origin',
      headers: {
        accept: 'application/json',
        ...(use ? { 'x-af-use': '1' } : {}),
      },
    }).catch(() => null)
    if (!res || res.status !== 401) return
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    if (!done && body.error === 'idle') {
      done = true
      signOutIdle()
    }
  }
  for (const e of USE_EVENTS)
    target.addEventListener(e, mark, { passive: true, capture: true })
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible') {
      mark()
      void tick()
    }
  })
  const timer = setInterval(() => void tick(), TICK_MS)
  void tick()
  return () => {
    done = true
    clearInterval(timer)
  }
}
