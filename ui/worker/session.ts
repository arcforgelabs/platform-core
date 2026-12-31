// The console signs out after 1 hour with no use (24 Nov 2026: one
// truth for the session, and a quick, visible sign-out). The Access session
// lasts 8 hours and does not know about use, so the Worker keeps its own
// last-use time in a sealed cookie, shared by all tabs of the browser.
//
// - A new Access sign-in (a newer token iat) starts the clock again.
// - Only the page's use ticker (GET /api/session with x-af-use: 1, sent when
//   the person used the page in the last minute) moves the clock. Other
//   calls, such as a list that refreshes itself, only read it.
// - After 1 hour with no use, every API call answers 401 {error: 'idle'}.
//   The page then signs out at /auth/sign-out (sign-out.ts).
import type { Identity } from './access'
import { cookieOf, open, seal, setCookie } from './sealed-cookie'

export const SESSION_COOKIE = '__Host-af-session'
export const SESSION_PATH = '/api/session'
export const IDLE_MS = 60 * 60 * 1000
// The cookie outlives the longest Keycloak session (10 hours).
const COOKIE_SECONDS = 10 * 60 * 60
// A use moves the clock at most once a minute: fewer new cookies.
const MOVE_MS = 60 * 1000

type Clock = { who: string; used: number; exp: number }

export type SessionCheck =
  { idle: true } | { idle: false; leftMs: number; cookie?: string }

function whoOf(identity: Identity): string {
  return identity.uid || identity.email
}

export async function checkSession(
  request: Request,
  identity: Identity,
  key: CryptoKey,
  now: number,
  use: boolean
): Promise<SessionCheck> {
  const who = whoOf(identity)
  const held = await open<Clock>(key, cookieOf(request, SESSION_COOKIE), now)
  const signedIn = (identity.issuedAt ?? now / 1000) * 1000
  // Another person's clock (another sign-in on this browser) does not count.
  const last = Math.max(
    held && held.who === who && typeof held.used === 'number' ? held.used : 0,
    signedIn
  )
  if (now - last > IDLE_MS) return { idle: true }
  const used = use && now - last >= MOVE_MS ? now : last
  const leftMs = IDLE_MS - (now - used)
  if (held && held.who === who && held.used === used)
    return { idle: false, leftMs }
  const clock: Clock = { who, used, exp: now + COOKIE_SECONDS * 1000 }
  return {
    idle: false,
    leftMs,
    cookie: setCookie(SESSION_COOKIE, await seal(key, clock), COOKIE_SECONDS),
  }
}
