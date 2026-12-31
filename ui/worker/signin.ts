// The console's own sign-in (platform#1927, 27 Nov 2026: option C).
// The Worker signs the person in at Keycloak itself, so a person with no box
// takes no Cloudflare Zero Trust seat. Access stays in front of boxes, WARP
// and the staff paths (/api/staff/*), which index.ts still checks with
// verifyAccess.
//
//   GET /auth/sign-in?to=<console path>[&fresh=1]   to Keycloak (PKCE)
//   GET /auth/callback?code&state                    back from Keycloak
//
// Keycloak client "console-signin" (tofu/keycloak console-signin.tf): public,
// PKCE S256 required, one exact return address. No new secret: the cookies
// are sealed with the key derived from the Worker's Keycloak secret
// (sealed-cookie.ts), like the account page (routes/me-account.ts).
//
// The session cookie holds the person's claims and their Keycloak refresh
// token, sealed (AES-GCM), HttpOnly, Secure, SameSite=Lax, host-only. Every
// CHECK_MS the Worker refreshes the token at Keycloak: a session ended there
// (sign-out, a removed or disabled person, the 10 hour cap) ends the console
// session at the next check. When Keycloak cannot be reached, the held
// session is kept at most GRACE_MS after the last good check, then refused.
import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose'
import { ACCOUNT_ID, type Identity } from './access'
import {
  b64url,
  cookieKey,
  cookieOf,
  open,
  seal,
  setCookie,
} from './sealed-cookie'

export const CLIENT_ID = 'console-signin'
export const SIGN_IN = '/auth/sign-in'
const CALLBACK = '/auth/callback'
const ARCHIVE_COOKIE = '__Host-af-archive'
const SIGNIN_COOKIE = '__Host-af-signin'
const SIGNIN_FLOW_COOKIE = '__Host-af-signin-flow'
const SIGNIN_TRIED_COOKIE = '__Host-af-signin-tried'
const TRIED_SECONDS = 30
const MAX_COOKIE = 3800
const RETRY_MS = 60 * 1000

const FLOW_SECONDS = 600
// The longest Keycloak session (tofu/keycloak sso_session_max_lifespan).
const SESSION_SECONDS = 10 * 60 * 60
// Parallel API calls at this mark may each spend the same refresh token.
// That is fine while the realm keeps refresh tokens reusable (tofu/keycloak
// sets no revoke_refresh_token); turning rotation on would sign people out.
export const CHECK_MS = 5 * 60 * 1000
export const GRACE_MS = 15 * 60 * 1000
// A fresh sign-in (prompt=login) must be this new when it comes back.
const FRESH_SECONDS = 2 * 60
const ARCHIVE_FRESH_SECONDS = 10 * 60

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const BOX = /^[bc][0-9a-hjkmnp-tv-z]{5}$/
const AMR = ['pwd', 'otp', 'hwk']
// A console path to come back to: one leading slash, never another site.
const BACK = /^\/(?![/\\])[A-Za-z0-9/_.~%?=&-]{0,300}$/

export interface SignInEnv {
  // 'on': the console signs people in itself (tofu/console console_signin).
  CONSOLE_SIGNIN?: string
  KEYCLOAK_ISSUER?: string
  KEYCLOAK_CLIENT_SECRET?: string
  CONSOLE_ORIGIN?: string
  // Per-address limit on the sign-in paths (tofu/console AUTH_LIMITER).
  AUTH_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> }
}

export type Deps = {
  fetcher?: typeof fetch
  keys?: JWTVerifyGetKey
  now?: number
}

type AccessSession = { uid: string; session: string }
type ArchiveSession = AccessSession & { box: string }

type Flow = {
  state: string
  nonce: string
  verifier: string
  to: string
  fresh: boolean
  archive?: ArchiveSession
  exp: number
}

// What the session cookie holds. rt: the Keycloak refresh token.
type Held = {
  uid: string
  email: string
  name: string
  orgs: string[]
  amr: string[]
  authTime?: number
  // When the person signed in to the console (seconds): the idle clock
  // starts here (session.ts).
  issuedAt: number
  rt: string
  checked: number
  // Keycloak could not be reached: ask again only after this time, so an
  // outage is not one token call for every API call.
  retry?: number
  exp: number
}

// On: the console signs people in itself. Off (not turned on, or no issuer
// or no cookie key):
// index.ts keeps the Access check on every path, which fails closed once
// the console Access app covers only the staff paths.
export function signInOn(env: SignInEnv): boolean {
  return !!(
    env.CONSOLE_SIGNIN === 'on' &&
    env.KEYCLOAK_ISSUER &&
    env.KEYCLOAK_CLIENT_SECRET
  )
}

export function archiveAccessOn(env: SignInEnv): boolean {
  return !!(env.KEYCLOAK_ISSUER && env.KEYCLOAK_CLIENT_SECRET)
}

export function isSignInPath(path: string): boolean {
  return path === SIGN_IN || path === CALLBACK
}

// Each cookie has its own key. An archive grant cannot open as a session.
const keyOf = (env: SignInEnv, kind: 'flow' | 'held' | 'archive') =>
  cookieKey(env.KEYCLOAK_CLIENT_SECRET as string, `console-signin-${kind}-v1`)

// Call after checking the Access assertion. A new Access session needs its
// own Keycloak check, even when the same person signs back in.
export async function archiveAccessSession(
  request: Request,
  uid: string
): Promise<AccessSession | null> {
  const assertion = request.headers.get('cf-access-jwt-assertion')
  if (!assertion || !UID.test(uid)) return null
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(assertion)
  )
  return { uid, session: b64url(new Uint8Array(digest)) }
}

export async function archiveFresh(
  request: Request,
  env: SignInEnv,
  uid: string,
  box: string,
  now = Date.now()
): Promise<boolean> {
  if (!archiveAccessOn(env)) return false
  const access = await archiveAccessSession(request, uid)
  if (!access) return false
  const cookie = await open<ArchiveSession & { exp: number }>(
    await keyOf(env, 'archive'),
    cookieOf(request, ARCHIVE_COOKIE),
    now
  )
  return (
    cookie?.uid === uid &&
    cookie.box === box &&
    cookie.session === access.session
  )
}

const issuerOf = (env: SignInEnv) =>
  (env.KEYCLOAK_ISSUER as string).replace(/\/+$/, '')

const keySets = new Map<string, JWTVerifyGetKey>()
function keysOf(issuer: string): JWTVerifyGetKey {
  let keys = keySets.get(issuer)
  if (!keys) {
    keys = createRemoteJWKSet(
      new URL(`${issuer}/protocol/openid-connect/certs`)
    )
    keySets.set(issuer, keys)
  }
  return keys
}

function safeBack(to: string | null): string {
  return to && BACK.test(to) ? to : '/'
}

function noStore(status: number, headers: Record<string, string> = {}) {
  return new Response(null, {
    status,
    headers: { 'cache-control': 'no-store', ...headers },
  })
}

function failed(cookies: string[]): Response {
  const headers = new Headers({
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  })
  for (const c of cookies) headers.append('set-cookie', c)
  return new Response(
    'The sign-in did not finish. Open the console again to sign in.\n',
    { status: 400, headers }
  )
}

async function challengeOf(verifier: string): Promise<string> {
  return b64url(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    )
  )
}

const random = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)))

// The claims the console uses, from a checked ID token.
function claimsOf(payload: JWTPayload) {
  const sub = typeof payload.sub === 'string' ? payload.sub : ''
  const email =
    typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
  if (!UID.test(sub) || !email) return null
  const name =
    typeof payload.name === 'string' && payload.name.trim()
      ? payload.name.trim()
      : email.split('@')[0]
  // organization:* gives a list of aliases; with attributes it is a map.
  const raw = payload.organization
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? [raw]
      : raw && typeof raw === 'object'
        ? Object.keys(raw)
        : []
  const orgs = list
    .filter((o): o is string => typeof o === 'string' && ACCOUNT_ID.test(o))
    .sort()
  const amr = (Array.isArray(payload.amr) ? payload.amr : []).filter(
    (m): m is string => typeof m === 'string' && AMR.includes(m)
  )
  const t = payload.auth_time
  const authTime =
    typeof t === 'number' && Number.isSafeInteger(t) && t > 0 ? t : undefined
  return { uid: sub, email, name, orgs, amr, authTime }
}

async function checkIdToken(
  token: unknown,
  env: SignInEnv,
  deps: Deps,
  nonce?: string
) {
  if (typeof token !== 'string') return null
  try {
    const { payload } = await jwtVerify(
      token,
      deps.keys ?? keysOf(issuerOf(env)),
      {
        issuer: issuerOf(env),
        audience: CLIENT_ID,
        algorithms: ['RS256'],
        currentDate: deps.now ? new Date(deps.now) : undefined,
      }
    )
    if (payload.azp !== undefined && payload.azp !== CLIENT_ID) return null
    if (nonce !== undefined && payload.nonce !== nonce) return null
    return claimsOf(payload)
  } catch {
    return null
  }
}

async function tokenCall(
  env: SignInEnv,
  deps: Deps,
  body: Record<string, string>
): Promise<{ status: number; json: Record<string, unknown> } | null> {
  try {
    const res = await (deps.fetcher ?? fetch)(
      `${issuerOf(env)}/protocol/openid-connect/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: CLIENT_ID, ...body }),
      }
    )
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return { status: res.status, json }
  } catch {
    return null
  }
}

async function limited(request: Request, env: SignInEnv): Promise<boolean> {
  const ip = request.headers.get('cf-connecting-ip')
  if (!env.AUTH_LIMITER || !ip) return false
  return !(await env.AUTH_LIMITER.limit({ key: `auth:${ip}` })).success
}

// GET /auth/sign-in and /auth/callback. Null for any other path.
export async function handleSignIn(
  request: Request,
  env: SignInEnv,
  deps: Deps = {},
  access?: AccessSession
): Promise<Response | null> {
  const url = new URL(request.url)
  if (!isSignInPath(url.pathname)) return null
  const archiveAccess = !signInOn(env)
  if (archiveAccess && (!archiveAccessOn(env) || !access)) return noStore(404)
  if (request.method !== 'GET') return noStore(405, { allow: 'GET' })
  if (await limited(request, env)) return noStore(429, { 'retry-after': '60' })
  const now = deps.now ?? Date.now()
  const flowKey = await keyOf(env, 'flow')
  const key = await keyOf(env, 'held')
  const origin = env.CONSOLE_ORIGIN || url.origin
  const redirectUri = `${origin}${CALLBACK}`

  if (url.pathname === SIGN_IN) {
    const box = url.searchParams.get('archive')
    const archive =
      archiveAccess && box && BOX.test(box) && access
        ? { ...access, box }
        : undefined
    if (archiveAccess && !archive) return noStore(404)
    if (
      !archiveAccess &&
      cookieOf(request, SIGNIN_TRIED_COOKIE) &&
      !(await open<Held>(key, cookieOf(request, SIGNIN_COOKIE), now))
    )
      return failed([setCookie(SIGNIN_TRIED_COOKIE, '', 0)])
    const flow: Flow = {
      state: random(24),
      nonce: random(24),
      verifier: random(32),
      to: safeBack(url.searchParams.get('to')),
      fresh: archiveAccess || url.searchParams.get('fresh') === '1',
      archive,
      exp: now + FLOW_SECONDS * 1000,
    }
    const q = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      // organization:* puts every account of the person in one claim
      // (tofu/keycloak main.tf, the same scope Access asked for).
      scope: 'openid email profile organization:*',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: await challengeOf(flow.verifier),
      code_challenge_method: 'S256',
    })
    // A fresh sign-in for a big action: Keycloak asks again, whatever
    // session it has (routes/removals.ts).
    if (flow.fresh) {
      q.set('prompt', 'login')
      q.set('max_age', '0')
    }
    return noStore(302, {
      location: `${issuerOf(env)}/protocol/openid-connect/auth?${q}`,
      'set-cookie': setCookie(
        SIGNIN_FLOW_COOKIE,
        await seal(flowKey, flow),
        FLOW_SECONDS
      ),
    })
  }

  // The callback: one flow, one state, one code.
  const clearFlow = setCookie(SIGNIN_FLOW_COOKIE, '', 0)
  const flow = await open<Flow>(
    flowKey,
    cookieOf(request, SIGNIN_FLOW_COOKIE),
    now
  )
  const code = url.searchParams.get('code')
  if (!flow || url.searchParams.get('state') !== flow.state || !code)
    return failed([clearFlow])
  if (
    archiveAccess
      ? !access ||
        !flow.archive ||
        flow.archive.uid !== access.uid ||
        flow.archive.session !== access.session
      : flow.archive
  )
    return failed([clearFlow])
  const got = await tokenCall(env, deps, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: flow.verifier,
  })
  if (!got || got.status !== 200) return failed([clearFlow])
  const claims = await checkIdToken(got.json.id_token, env, deps, flow.nonce)
  if (!claims) return failed([clearFlow])
  // A fresh sign-in that came back without a new sign-in would send the
  // person round again without end.
  if (
    flow.fresh &&
    !(claims.authTime && now / 1000 - claims.authTime <= FRESH_SECONDS)
  )
    return failed([clearFlow])
  if (flow.archive) {
    const authTime = claims.authTime ?? 0
    if (claims.uid !== flow.archive.uid || authTime > now / 1000 + 30)
      return failed([clearFlow])
    const grant = {
      ...flow.archive,
      exp: (authTime + ARCHIVE_FRESH_SECONDS) * 1000,
    }
    const headers = new Headers({
      location: flow.to,
      'cache-control': 'no-store',
    })
    headers.append('set-cookie', clearFlow)
    headers.append(
      'set-cookie',
      setCookie(
        ARCHIVE_COOKIE,
        await seal(await keyOf(env, 'archive'), grant),
        ARCHIVE_FRESH_SECONDS
      )
    )
    return new Response(null, { status: 302, headers })
  }
  if (typeof got.json.refresh_token !== 'string') return failed([clearFlow])
  const held: Held = {
    ...claims,
    issuedAt: Math.floor(now / 1000),
    rt: got.json.refresh_token,
    checked: now,
    exp: now + SESSION_SECONDS * 1000,
  }
  const sealed = await seal(key, held)
  // A browser keeps a cookie of about 4 KB at most. A bigger one would be
  // dropped, and the page would send the person round again.
  if (sealed.length > MAX_COOKIE) return failed([clearFlow])
  const headers = new Headers({
    location: flow.to,
    'cache-control': 'no-store',
  })
  headers.append('set-cookie', clearFlow)
  headers.append(
    'set-cookie',
    setCookie(SIGNIN_COOKIE, sealed, SESSION_SECONDS)
  )
  // A short mark: a sign-in that starts again at once with no session
  // means the browser did not keep the session cookie. Stop there.
  headers.append(
    'set-cookie',
    setCookie(SIGNIN_TRIED_COOKIE, '1', TRIED_SECONDS)
  )
  return new Response(null, { status: 302, headers })
}

function identityOf(h: Held): Identity {
  return {
    email: h.email,
    name: h.name,
    uid: h.uid,
    orgs: h.orgs,
    amr: h.amr,
    ...(h.authTime ? { authTime: h.authTime } : {}),
    issuedAt: h.issuedAt,
  }
}

export const clearSignIn = () => setCookie(SIGNIN_COOKIE, '', 0)

// A session cookie that opens, with no Keycloak call: enough to serve the
// page shell, never enough for an API answer.
export async function hasSession(
  request: Request,
  env: SignInEnv,
  now = Date.now()
): Promise<boolean> {
  if (!signInOn(env)) return true
  const key = await keyOf(env, 'held')
  return !!(await open<Held>(key, cookieOf(request, SIGNIN_COOKIE), now))
}

// The person of an API call. identity null: not signed in (cookie, when set,
// clears the ended session). cookie: the session after a refresh.
export async function sessionOf(
  request: Request,
  env: SignInEnv,
  deps: Deps = {}
): Promise<{ identity: Identity | null; cookie?: string }> {
  const now = deps.now ?? Date.now()
  const key = await keyOf(env, 'held')
  const held = await open<Held>(key, cookieOf(request, SIGNIN_COOKIE), now)
  if (!held || typeof held.rt !== 'string' || !UID.test(held.uid))
    return { identity: null }
  if (now - held.checked < CHECK_MS) return { identity: identityOf(held) }
  if (held.retry && now < held.retry && now - held.checked < GRACE_MS)
    return { identity: identityOf(held) }

  const got = await tokenCall(env, deps, {
    grant_type: 'refresh_token',
    refresh_token: held.rt,
  })
  // Keycloak said no: the session ended there (sign-out, a removed or
  // disabled person, its time cap). End it here too.
  if (got && (got.status === 400 || got.status === 401))
    return { identity: null, cookie: clearSignIn() }
  if (
    !got ||
    got.status !== 200 ||
    typeof got.json.refresh_token !== 'string'
  ) {
    if (now - held.checked >= GRACE_MS) return { identity: null }
    const wait: Held = { ...held, retry: now + RETRY_MS }
    return {
      identity: identityOf(held),
      cookie: setCookie(
        SIGNIN_COOKIE,
        await seal(key, wait),
        Math.max(1, Math.floor((held.exp - now) / 1000))
      ),
    }
  }
  const claims = await checkIdToken(got.json.id_token, env, deps)
  // Another person, or no valid ID token: never mix two people.
  if (!claims || claims.uid !== held.uid)
    return { identity: null, cookie: clearSignIn() }
  const next: Held = {
    ...held,
    ...claims,
    // The sign-in time stays the console's own (the idle clock).
    issuedAt: held.issuedAt,
    rt: got.json.refresh_token,
    checked: now,
    retry: undefined,
  }
  return {
    identity: identityOf(next),
    cookie: setCookie(
      SIGNIN_COOKIE,
      await seal(key, next),
      Math.max(1, Math.floor((next.exp - now) / 1000))
    ),
  }
}
