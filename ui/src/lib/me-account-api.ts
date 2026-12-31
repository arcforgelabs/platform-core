import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiErrorOf, demo, sendJson } from '@/lib/api'

// The person's own account (ui/worker/routes/me-account.ts). The Worker
// reads it from Keycloak as the person; Keycloak never shows its own page.
export type MeAccount = {
  localStaging?: boolean
  profile: { email: string; firstName: string; lastName: string }
  methods: { id: string; type: string; label: string; created: number | null }[]
  sessions: {
    id: string
    device: string
    ip: string
    started: number | null
    lastAccess: number | null
    current: boolean
  }[]
  linked: {
    alias: string
    name: string
    connected: boolean
    username: string
  }[]
}

const BASE = '/api/me/account'

// Changes run on the Arc Forge sign-in pages, then come back to this page.
export function actionUrl(
  q: { add: string } | { remove: string } | { link: string }
): string {
  return `${BASE}/action?${new URLSearchParams(q as Record<string, string>)}`
}

const demoAccount: MeAccount = {
  profile: {
    email: 'jordan@acme.example',
    firstName: 'Jordan',
    lastName: 'Lee',
  },
  methods: [
    { id: 'p1', type: 'password', label: '', created: Date.UTC(2026, 10, 1) },
  ],
  sessions: [
    {
      id: 's1',
      device: 'Firefox on Linux',
      ip: '203.0.113.7',
      started: Date.UTC(2026, 10, 16, 9),
      lastAccess: Date.UTC(2026, 10, 16, 10),
      current: true,
    },
  ],
  linked: [
    { alias: 'google', name: 'Google', connected: false, username: '' },
    { alias: 'github', name: 'GitHub', connected: false, username: '' },
  ],
}

// The page needs a fresh Keycloak sign-in: it shows a button for it.
export class NeedAccountSignIn extends Error {
  constructor() {
    super('Keycloak sign-in needed')
  }
}

const CONNECT_KEY = 'me-account-connect'
const CONNECT_WAIT = 2 * 60 * 1000

function connectedRecently(): boolean {
  try {
    const at = Number(sessionStorage.getItem(CONNECT_KEY))
    return at > 0 && Date.now() - at < CONNECT_WAIT
  } catch {
    // No storage: do not go automatically, so it cannot loop.
    return true
  }
}

function markConnect() {
  try {
    sessionStorage.setItem(CONNECT_KEY, String(Date.now()))
  } catch {
    // Not stored: connectedRecently() is then true.
  }
}

function clearConnect() {
  try {
    sessionStorage.removeItem(CONNECT_KEY)
  } catch {
    // Nothing to clear.
  }
}

// The button on the page: start the trip by hand, once. ask: open the
// sign-in page when Keycloak has no session.
// The page a trip to the sign-in pages comes back to: General or Security.
function fromHere(url: string): string {
  if (window.location.pathname !== '/settings/general') return url
  return `${url}${url.includes('?') ? '&' : '?'}from=general`
}

export function connectMeAccount(opts: { ask?: boolean } = {}) {
  markConnect()
  window.location.assign(fromHere(`${BASE}/connect${opts.ask ? '?ask=1' : ''}`))
}

export function useMeAccount() {
  return useQuery({
    queryKey: ['me-account'],
    queryFn: async () => {
      if (demo) return demoAccount
      const res = await fetch(BASE, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      })
      // The short-lived token has run out: get a new one, with no page when
      // the person is still signed in, and come back here.
      if (res.status === 401) {
        const { connect } = (await res
          .clone()
          .json()
          .catch(() => ({}))) as { connect?: string }
        // Go once. If the trip came back with no token (for example, the
        // sign-in pages are signed in as another person), going again loops
        // the page without end (24 Nov 2026). Then show the error
        // and let the person start again by hand.
        if (connect?.startsWith('/api/me/account/')) {
          if (!connectedRecently()) {
            markConnect()
            window.location.assign(fromHere(connect))
            return new Promise<MeAccount>(() => {})
          }
          // Not an ApiError: a 401 ApiError means the Access session ended,
          // and the app then reloads or shows the signed-out page
          // (session.ts). Here only the Keycloak token is missing, and the
          // page asks with a button.
          throw new NeedAccountSignIn()
        }
      }
      if (!res.ok) throw await apiErrorOf(res)
      clearConnect()
      return (await res.json()) as MeAccount
    },
    staleTime: 60 * 1000,
    // A refetch on focus could start the trip again and reload the page.
    refetchOnWindowFocus: false,
  })
}

export function useSignOutDevice() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => sendJson('POST', `${BASE}/sign-out`, { id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me-account'] }),
  })
}

export function useUnlink() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (alias: string) =>
      sendJson('POST', `${BASE}/unlink`, { alias }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me-account'] }),
  })
}
