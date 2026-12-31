// The person's own account, in the console (16 Nov 2026: account
// details in the console, Keycloak in the background only, no stock Keycloak
// page). The Worker acts as the person, never as an admin: it signs them in
// to the public client "console-account" (tofu/keycloak me-account.tf) with
// PKCE and no secret, and calls Keycloak's Account REST API with their own
// short-lived token. That token can do only what the stock account page can.
//
// - Reads (one call): name and email, sign-in methods, devices, linked
//   Google or GitHub.
// - Sign out a device and unlink a provider: Account REST API.
// - Every other change (name, password, code app, recovery codes, passkey,
//   security key, remove a method, link a provider) runs on the Arc Forge
//   sign-in pages as Keycloak's own application-initiated action
//   (kc_action), so Keycloak asks for a fresh sign-in where it must.
//
// The token lives only in an encrypted, HttpOnly cookie for its own lifetime
// (5 minutes). Its key is derived from the Worker's Keycloak secret with
// HKDF, so there is no new key to place. The token's subject must be the
// person Access signed in: a cookie from another person is refused.
import { HttpError } from '../authz'
import { KeycloakError } from '../keycloak'
import {
  b64url,
  cookieKey,
  cookieOf,
  fromB64url,
  open,
  seal,
  setCookie,
} from '../sealed-cookie'
import { json, type Route, type RouteContext } from './context'

const enc = new TextEncoder()
const dec = new TextDecoder()

export const CLIENT_ID = 'console-account'
export const DONE_PATH = '/api/me/account/done'
export const PAGE = '/settings/security'
// Where the sign-out trip goes on (sign-out.ts).
const SIGNED_OUT_PATH = '/auth/signed-out'
// Your name is under General (25 Nov 2026); a name change goes back
// there.
const GENERAL = '/settings/general'
const TOKEN_COOKIE = '__Host-af-account'
const FLOW_COOKIE = '__Host-af-account-flow'
const FLOW_SECONDS = 600

// Keycloak 26.8.1 action names.
const ADD: Record<string, string> = {
  name: 'UPDATE_PROFILE',
  password: 'UPDATE_PASSWORD',
  'code-app': 'CONFIGURE_TOTP',
  'recovery-codes': 'CONFIGURE_RECOVERY_AUTHN_CODES',
  passkey: 'webauthn-register-passwordless',
  'security-key': 'webauthn-register',
}
const STATUS = new Set(['success', 'cancelled', 'error'])
const ID = /^[0-9a-zA-Z-]{1,64}$/
const ALIAS = /^[a-z0-9-]{1,32}$/

type Flow = {
  uid: string
  state: string
  verifier: string
  silent: boolean
  // The kc_action that started this flow, if any; it is asked again when a
  // silent start finds no Keycloak session.
  action?: string
  // This trip only ends the Keycloak session (sign-out.ts): it gets the
  // person's refresh token, so the logout needs no "sign out?" page.
  end?: boolean
  // The page to come back to, when it is not Security.
  page?: typeof GENERAL
  exp: number
}
type Held = { token: string; sub: string; exp: number }

// --- the sign-in round trip ------------------------------------------------

async function challengeOf(verifier: string): Promise<string> {
  return b64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier)))
  )
}

function issuerUrl(issuer: string, path: string): string {
  return `${issuer.replace(/\/+$/, '')}${path}`
}

async function start(
  ctx: RouteContext,
  key: CryptoKey,
  now: number,
  opts: {
    silent: boolean
    action?: string
    end?: boolean
    page?: typeof GENERAL
  }
): Promise<Response> {
  const { issuer } = ctx.meAccount!
  const flow: Flow = {
    uid: ctx.identity.uid,
    state: b64url(crypto.getRandomValues(new Uint8Array(24))),
    verifier: b64url(crypto.getRandomValues(new Uint8Array(32))),
    silent: opts.silent,
    action: opts.action,
    ...(opts.end ? { end: true } : {}),
    page: opts.page,
    exp: now + FLOW_SECONDS * 1000,
  }
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: `${ctx.url.origin}${DONE_PATH}`,
    response_type: 'code',
    scope: 'openid',
    state: flow.state,
    code_challenge: await challengeOf(flow.verifier),
    code_challenge_method: 'S256',
  })
  // The sign-in page opens on the person the console has, not a blank form.
  if (ctx.identity.email) q.set('login_hint', ctx.identity.email)
  if (opts.silent) q.set('prompt', 'none')
  if (opts.action) {
    q.set('kc_action', opts.action)
    q.set('max_age', '0')
    // Provider enforcement of this essential claim must be verified on the
    // target realm before rollout. Callback checks alone cannot undo an action.
    q.set(
      'claims',
      JSON.stringify({
        id_token: { sub: { essential: true, value: ctx.identity.uid } },
      })
    )
  }
  return new Response(null, {
    status: 302,
    headers: {
      location: `${issuerUrl(issuer, '/protocol/openid-connect/auth')}?${q}`,
      'set-cookie': setCookie(FLOW_COOKIE, await seal(key, flow), FLOW_SECONDS),
      'cache-control': 'no-store',
    },
  })
}

function subOf(token: string): string | null {
  try {
    const body = JSON.parse(dec.decode(fromB64url(token.split('.')[1]))) as {
      sub?: unknown
    }
    return typeof body.sub === 'string' ? body.sub : null
  } catch {
    return null
  }
}

function back(done: string | null, cookies: string[], page = PAGE): Response {
  const headers = new Headers({
    location: done ? `${page}?done=${done}` : page,
    'cache-control': 'no-store',
  })
  for (const c of cookies) headers.append('set-cookie', c)
  return new Response(null, { status: 302, headers })
}

async function done(
  request: Request,
  ctx: RouteContext,
  key: CryptoKey,
  now: number
): Promise<Response> {
  const p = ctx.url.searchParams
  const flow = await open<Flow>(key, cookieOf(request, FLOW_COOKIE), now)
  const clearFlow = setCookie(FLOW_COOKIE, '', 0)
  const status = p.get('kc_action_status')
  const shown = status ? (STATUS.has(status) ? status : 'error') : null
  if (!flow || flow.uid !== ctx.identity.uid || p.get('state') !== flow.state)
    return back('error', [clearFlow])
  if (flow.end) return endKeycloak(ctx, flow, p.get('code'), clearFlow)
  const page = flow.page ?? PAGE

  // No Keycloak session for a silent start. A change the person picked asks
  // on the sign-in page. Only opening the page does not: the console session
  // (Access, 8 hours) outlives the Keycloak one (1 hour idle), so Settings
  // would land on the sign-in page (24 Nov 2026). The page asks
  // instead, with a button.
  if (p.get('error') === 'login_required' && flow.silent)
    return flow.action
      ? start(ctx, key, now, {
          silent: false,
          action: flow.action,
          page: flow.page,
        })
      : back('sign-in', [clearFlow], page)
  const code = p.get('code')
  if (!code) return back(shown ?? 'error', [clearFlow], page)

  const res = await fetch(
    issuerUrl(ctx.meAccount!.issuer, '/protocol/openid-connect/token'),
    {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        code,
        redirect_uri: `${ctx.url.origin}${DONE_PATH}`,
        code_verifier: flow.verifier,
      }),
    }
  )
  if (!res.ok) return back('error', [clearFlow], page)
  const body = (await res.json()) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
  }
  const token = body.access_token ?? ''
  const sub = subOf(token)
  if (!sub) return back('error', [clearFlow], page)
  // Only the person Access signed in. Another person's Keycloak session is
  // ended at once: left alive, the next console sign-in would go through
  // silently as that person.
  if (sub !== ctx.identity.uid) {
    if (body.refresh_token)
      await fetch(
        issuerUrl(ctx.meAccount!.issuer, '/protocol/openid-connect/logout'),
        {
          method: 'POST',
          body: new URLSearchParams({
            client_id: CLIENT_ID,
            refresh_token: body.refresh_token,
          }),
        }
      ).catch(() => undefined)
    return back('other-person', [clearFlow], page)
  }
  const seconds = Math.max(0, Math.min(300, (body.expires_in ?? 0) - 10))
  const held: Held = { token, sub, exp: now + seconds * 1000 }
  return back(
    shown,
    [clearFlow, setCookie(TOKEN_COOKIE, await seal(key, held), seconds)],
    page
  )
}

// The sign-out trip (sign-out.ts): a silent sign-in for the refresh token,
// then a logout with it from the Worker, so Keycloak shows no "sign out?"
// page. No Keycloak session (login_required): nothing to end. Whoever the
// session belongs to, it ends: left alive, the next sign-in would go
// through as that person. If that logout fails, Keycloak's own logout page
// ends it (with the ID token, so it does not ask).
async function endKeycloak(
  ctx: RouteContext,
  flow: Flow,
  code: string | null,
  clearFlow: string
): Promise<Response> {
  const issuer = ctx.meAccount!.issuer
  const signedOut = `${ctx.url.origin}${SIGNED_OUT_PATH}`
  const go = (location: string) =>
    new Response(null, {
      status: 302,
      headers: {
        location,
        'cache-control': 'no-store',
        'set-cookie': clearFlow,
      },
    })
  if (!code) return go(signedOut)
  const res = await fetch(issuerUrl(issuer, '/protocol/openid-connect/token'), {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code,
      redirect_uri: `${ctx.url.origin}${DONE_PATH}`,
      code_verifier: flow.verifier,
    }),
  }).catch(() => null)
  const body = (res?.ok ? await res.json().catch(() => ({})) : {}) as {
    refresh_token?: string
    id_token?: string
  }
  if (body.refresh_token) {
    const out = await fetch(
      issuerUrl(issuer, '/protocol/openid-connect/logout'),
      {
        method: 'POST',
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          refresh_token: body.refresh_token,
        }),
      }
    ).catch(() => null)
    if (out?.ok) return go(signedOut)
  }
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    post_logout_redirect_uri: signedOut,
  })
  if (body.id_token) q.set('id_token_hint', body.id_token)
  return go(`${issuerUrl(issuer, '/protocol/openid-connect/logout')}?${q}`)
}

// --- the Account REST API, as the person ------------------------------------

class NeedSignIn extends Error {}

async function held(
  request: Request,
  ctx: RouteContext,
  key: CryptoKey,
  now: number
): Promise<string> {
  const h = await open<Held>(key, cookieOf(request, TOKEN_COOKIE), now)
  if (!h || h.sub !== ctx.identity.uid) throw new NeedSignIn()
  return h.token
}

async function account(
  ctx: RouteContext,
  token: string,
  method: string,
  path: string
): Promise<Response> {
  const res = await fetch(issuerUrl(ctx.meAccount!.issuer, `/account${path}`), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
    },
  })
  if (res.status === 401) throw new NeedSignIn()
  if (!res.ok)
    throw new KeycloakError(res.status === 404 ? 502 : res.status, 'account')
  return res
}

type Profile = { email?: string; firstName?: string; lastName?: string }
type CredentialGroup = {
  type: string
  userCredentialMetadatas?: {
    credential: {
      id: string
      type: string
      userLabel?: string
      createdDate?: number
    }
  }[]
}
type Device = {
  os?: string
  browser?: string
  sessions?: {
    id: string
    ipAddress?: string
    started?: number
    lastAccess?: number
    current?: boolean
  }[]
}
type Linked = {
  providerAlias: string
  displayName?: string
  connected?: boolean
  linkedUsername?: string
}

async function overview(ctx: RouteContext, token: string) {
  const [profile, creds, devices, linked] = await Promise.all([
    account(ctx, token, 'GET', '').then((r) => r.json() as Promise<Profile>),
    account(ctx, token, 'GET', '/credentials').then(
      (r) => r.json() as Promise<CredentialGroup[]>
    ),
    account(ctx, token, 'GET', '/sessions/devices').then(
      (r) => r.json() as Promise<Device[]>
    ),
    account(ctx, token, 'GET', '/linked-accounts').then(
      (r) => r.json() as Promise<Linked[]>
    ),
  ])
  return {
    profile: {
      email: profile.email ?? '',
      firstName: profile.firstName ?? '',
      lastName: profile.lastName ?? '',
    },
    // Only id, type, label and date: never the credential data.
    methods: creds.flatMap((g) =>
      (g.userCredentialMetadatas ?? []).map((m) => ({
        id: m.credential.id,
        type: m.credential.type,
        label: m.credential.userLabel ?? '',
        created: m.credential.createdDate ?? null,
      }))
    ),
    sessions: devices.flatMap((d) =>
      (d.sessions ?? []).map((s) => ({
        id: s.id,
        device: [d.browser, d.os].filter(Boolean).join(' on '),
        ip: s.ipAddress ?? '',
        // Keycloak gives session times in seconds; the page wants ms.
        started: s.started ? s.started * 1000 : null,
        lastAccess: s.lastAccess ? s.lastAccess * 1000 : null,
        current: !!s.current,
      }))
    ),
    linked: linked.map((l) => ({
      alias: l.providerAlias,
      name: l.displayName ?? l.providerAlias,
      connected: !!l.connected,
      username: l.linkedUsername ?? '',
    })),
  }
}

// --- the routes ----------------------------------------------------------

const BASE = '/api/me/account'

export const handleMeAccount: Route = async (request, ctx) => {
  const { url } = ctx
  if (url.pathname !== BASE && !url.pathname.startsWith(`${BASE}/`)) return null
  const path0 = url.pathname.slice(BASE.length)
  // Sign-out goes on even when there is no account to end.
  if (path0 === '/end' && (!ctx.meAccount || !ctx.identity.uid))
    return new Response(null, {
      status: 302,
      headers: { location: SIGNED_OUT_PATH, 'cache-control': 'no-store' },
    })
  if (!ctx.meAccount || !ctx.identity.uid) throw new HttpError(404, 'not found')
  const key = await cookieKey(ctx.meAccount.keySource)
  const now = Date.now()
  const path = url.pathname.slice(BASE.length)

  if (request.method === 'GET' && path === '/done')
    return done(request, ctx, key, now)
  if (request.method === 'GET' && path === '/end')
    return start(ctx, key, now, { silent: true, end: true })
  const page = url.searchParams.get('from') === 'general' ? GENERAL : undefined
  if (request.method === 'GET' && path === '/connect')
    return start(ctx, key, now, {
      silent: url.searchParams.get('ask') !== '1',
      page,
    })
  if (request.method === 'GET' && path === '/action') {
    const p = url.searchParams
    const add = p.get('add')
    const remove = p.get('remove')
    const link = p.get('link')
    const given = [add, remove, link].filter((v) => v !== null)
    let action: string | undefined
    if (given.length === 1) {
      if (add && Object.hasOwn(ADD, add)) action = ADD[add]
      else if (remove && ID.test(remove)) action = `delete_credential:${remove}`
      else if (link && ALIAS.test(link)) action = `idp_link:${link}`
    }
    if (!action) throw new HttpError(400, 'unknown action')
    if (remove || link) {
      try {
        const token = await held(request, ctx, key, now)
        const { methods, linked } = await overview(ctx, token)
        if (
          remove &&
          (!methods.some(
            (m) =>
              m.id === remove &&
              [
                'webauthn',
                'webauthn-passwordless',
                'otp',
                'recovery-authn-codes',
              ].includes(m.type)
          ) ||
            !methods.some(
              (m) =>
                m.id !== remove &&
                ['password', 'webauthn-passwordless'].includes(m.type)
            ))
        )
          return json(
            {
              error: 'Keep a password or passkey before removing this method.',
            },
            403
          )
        if (link && !linked.some((l) => l.alias === link && !l.connected))
          return json({ error: 'not found' }, 404)
      } catch (e) {
        if (e instanceof NeedSignIn) return back('sign-in', [], PAGE)
        throw e
      }
    }
    // A name change starts on General and comes back there.
    return start(ctx, key, now, {
      silent: true,
      action,
      page: add === 'name' ? GENERAL : page,
    })
  }

  try {
    const token = await held(request, ctx, key, now)
    if (request.method === 'GET' && path === '')
      return json(await overview(ctx, token))
    if (request.method === 'POST' && path === '/sign-out') {
      const { id } = (await request.json().catch(() => ({}))) as {
        id?: unknown
      }
      if (typeof id !== 'string' || !ID.test(id))
        throw new HttpError(400, 'which device?')
      const { sessions } = await overview(ctx, token)
      if (!sessions.some((s) => s.id === id && !s.current))
        return json({ error: 'not found' }, 404)
      await account(ctx, token, 'DELETE', `/sessions/${id}`)
      return json({ ok: true })
    }
    if (request.method === 'POST' && path === '/unlink') {
      const { alias } = (await request.json().catch(() => ({}))) as {
        alias?: unknown
      }
      if (typeof alias !== 'string' || !ALIAS.test(alias))
        throw new HttpError(400, 'which provider?')
      const { methods, linked } = await overview(ctx, token)
      if (!linked.some((l) => l.alias === alias && l.connected))
        return json({ error: 'not found' }, 404)
      if (
        !methods.some(
          (m) => m.type === 'password' || m.type === 'webauthn-passwordless'
        )
      )
        return json(
          { error: 'Keep a password or passkey before unlinking.' },
          403
        )
      await account(ctx, token, 'DELETE', `/linked-accounts/${alias}`)
      return json({ ok: true })
    }
  } catch (e) {
    if (e instanceof NeedSignIn)
      return json({ error: 'sign in again', connect: `${BASE}/connect` }, 401)
    throw e
  }
  throw new HttpError(404, 'not found')
}
