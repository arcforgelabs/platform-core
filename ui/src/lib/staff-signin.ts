// platform#1927: with the console's own sign-in on, only /api/staff/ has
// the console Access app. A staff call with no Access session gets Access's
// redirect to its sign-in page on another origin, so fetch fails with no
// answer to read. The page then opens the staff sign-in as a page visit
// (worker/routes/step-up.ts, GET /api/staff/ready), which comes back here.
// /api/staff/high/ has its own answer for that (staff-api.ts sendHigh).
const KEY = 'console:staff-signin'
const ONCE_MS = 60 * 1000

export type StaffSignInDeps = {
  storage: Pick<Storage, 'getItem' | 'setItem'>
  now: number
  here: string
}

// Where to go, or null: not a staff call, or already tried within a minute
// (Access did not help, so the page must not go round without end).
export function staffSignInHref(
  path: string,
  { storage, now, here }: StaffSignInDeps
): string | null {
  if (!path.startsWith('/api/staff/') || path.startsWith('/api/staff/high/'))
    return null
  const last = storage.getItem(KEY)
  if (last && now - Number(last) < ONCE_MS) return null
  storage.setItem(KEY, String(now))
  return `/api/staff/ready?to=${encodeURIComponent(here)}`
}

// fetch, plus the staff sign-in when a staff call fails that way.
export async function fetchApi(path: string, init: RequestInit) {
  try {
    return await fetch(path, init)
  } catch (e) {
    if (e instanceof TypeError) {
      let href: string | null = null
      try {
        href = staffSignInHref(path, {
          storage: sessionStorage,
          now: Date.now(),
          here: location.pathname,
        })
      } catch {
        // No session storage: leave the error as it is.
      }
      if (href) location.assign(href)
    }
    throw e
  }
}
