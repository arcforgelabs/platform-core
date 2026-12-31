import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from 'jose'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import worker, { handleApi, type Env } from './index'
import { installation } from './installation'
import {
  archiveAccessSession,
  archiveFresh,
  CHECK_MS,
  CLIENT_ID,
  GRACE_MS,
  handleSignIn,
  sessionOf,
  type Deps,
} from './signin'

const ORIGIN = 'https://platform.example'
const ISSUER = 'https://accounts.example/realms/arcforge'
const UID = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const T0 = Date.UTC(2026, 10, 27, 4)

const env = {
  ASSETS: {
    fetch: async () => new Response('page', { status: 200 }),
  } as unknown as Fetcher,
  CLAWS: { get: async () => '[]' } as unknown as KVNamespace,
  ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
  ACCESS_AUD: 'staff-aud',
  CONSOLE_ORIGIN: ORIGIN,
  CONSOLE_SIGNIN: 'on',
  KEYCLOAK_ISSUER: ISSUER,
  KEYCLOAK_CLIENT_SECRET: 'fixture-secret',
} as unknown as Env

const archiveAccessEnv = {
  ...env,
  CONSOLE_SIGNIN: undefined,
}

let privateKey: CryptoKey
let otherKey: CryptoKey
let keys: Deps['keys']

beforeAll(async () => {
  const pair = await generateKeyPair('RS256')
  privateKey = pair.privateKey
  otherKey = (await generateKeyPair('RS256')).privateKey
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' }
  keys = createLocalJWKSet({ keys: [jwk] })
})

type Claims = Record<string, unknown>
async function idToken(
  claims: Claims = {},
  opts: { key?: CryptoKey; at?: number } = {}
) {
  const at = Math.floor((opts.at ?? T0) / 1000)
  return new SignJWT({
    sub: UID,
    email: 'Me@Example.com',
    name: 'Me Person',
    organization: ['cqrs00', 'not-an-account'],
    amr: ['pwd', 'hwk', 'odd'],
    auth_time: at,
    azp: CLIENT_ID,
    ...claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer((claims.iss as string) ?? ISSUER)
    .setAudience((claims.aud as string) ?? CLIENT_ID)
    .setIssuedAt(at)
    .setExpirationTime(at + 300)
    .sign(opts.key ?? privateKey)
}

// Keycloak's token endpoint: answers in order, and records each body.
function tokenEndpoint(...answers: (() => Promise<Response> | Response)[]) {
  const bodies: URLSearchParams[] = []
  const fetcher = (async (_url: string, init: RequestInit) => {
    bodies.push(new URLSearchParams(init.body as string))
    const next = answers.shift()
    if (!next) throw new Error('no more answers')
    return next()
  }) as unknown as typeof fetch
  return { fetcher, bodies }
}
const ok = (body: Claims) => () => Response.json(body)

function cookiesOf(res: Response): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of (
    res.headers as unknown as { getSetCookie(): string[] }
  ).getSetCookie()) {
    const [pair] = line.split(';')
    const i = pair.indexOf('=')
    out[pair.slice(0, i)] = pair.slice(i + 1)
  }
  return out
}

async function start(query = 'to=/claws') {
  const res = (await handleSignIn(
    new Request(`${ORIGIN}/auth/sign-in?${query}`),
    env,
    { now: T0 }
  ))!
  const to = new URL(res.headers.get('location')!)
  return { res, to, flow: cookiesOf(res)['__Host-af-signin-flow'] }
}

async function callback(
  flow: string,
  state: string,
  fetcher: typeof fetch,
  now = T0
) {
  return (await handleSignIn(
    new Request(`${ORIGIN}/auth/callback?code=c1&state=${state}`, {
      headers: { cookie: `__Host-af-signin-flow=${flow}` },
    }),
    env,
    { fetcher, keys, now }
  ))!
}

// A whole sign-in: the session cookie it sets.
async function signedIn(claims: Claims = {}, query?: string) {
  const { to, flow } = await start(query)
  const token = await idToken({
    nonce: to.searchParams.get('nonce'),
    ...claims,
  })
  const kc = tokenEndpoint(ok({ id_token: token, refresh_token: 'rt-1' }))
  const res = await callback(flow, to.searchParams.get('state')!, kc.fetcher)
  return { res, kc, session: cookiesOf(res)['__Host-af-signin'] }
}

describe('GET /auth/sign-in', () => {
  it('goes to Keycloak with PKCE, a state and a nonce, and keeps them sealed', async () => {
    const { res, to, flow } = await start()
    expect(res.status).toBe(302)
    expect(`${to.origin}${to.pathname}`).toBe(
      `${ISSUER}/protocol/openid-connect/auth`
    )
    const q = Object.fromEntries(to.searchParams)
    expect(q).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: `${ORIGIN}/auth/callback`,
      response_type: 'code',
      scope: 'openid email profile organization:*',
      code_challenge_method: 'S256',
    })
    expect(q.state).toMatch(/^[\w-]{32}$/)
    expect(q.nonce).toMatch(/^[\w-]{32}$/)
    expect(q.prompt).toBeUndefined()
    expect(flow).toBeTruthy()
    expect(flow).not.toContain(q.state)
  })

  it('asks Keycloak for a new sign-in when fresh=1', async () => {
    const { to } = await start('to=/claws&fresh=1')
    expect(to.searchParams.get('prompt')).toBe('login')
    expect(to.searchParams.get('max_age')).toBe('0')
  })

  it('answers 429 past the per-address limit, and only GET', async () => {
    const shut = {
      ...env,
      AUTH_LIMITER: { limit: async () => ({ success: false }) },
    } as Env
    const res = await handleSignIn(
      new Request(`${ORIGIN}/auth/sign-in`, {
        headers: { 'cf-connecting-ip': '192.0.2.1' },
      }),
      shut
    )
    expect(res!.status).toBe(429)
    const post = await handleSignIn(
      new Request(`${ORIGIN}/auth/sign-in`, { method: 'POST' }),
      env
    )
    expect(post!.status).toBe(405)
  })
})

describe('Archive step-up with Cloudflare Access', () => {
  const box = installation.staffAccount
  const assertion = 'fixture-access-session'
  const request = new Request(
    `${ORIGIN}/auth/sign-in?archive=${box}&to=/agents`,
    {
      headers: { 'cf-access-jwt-assertion': assertion },
    }
  )

  it('requires Access and signs in freshly for one box and one identity', async () => {
    expect(
      (await handleSignIn(request, archiveAccessEnv, { now: T0 }))!.status
    ).toBe(404)
    const access = (await archiveAccessSession(request, UID))!
    const start = (await handleSignIn(
      request,
      archiveAccessEnv,
      { now: T0 },
      access
    ))!
    const authorize = new URL(start.headers.get('location')!)
    expect(authorize.searchParams.get('prompt')).toBe('login')
    expect(authorize.searchParams.get('max_age')).toBe('0')
    const flow = cookiesOf(start)['__Host-af-signin-flow']
    const callback = new Request(
      `${ORIGIN}/auth/callback?code=c1&state=${authorize.searchParams.get('state')}`,
      { headers: { cookie: `__Host-af-signin-flow=${flow}` } }
    )

    const differentAccount = tokenEndpoint(
      ok({
        id_token: await idToken({
          nonce: authorize.searchParams.get('nonce'),
          sub: OTHER,
        }),
      })
    )
    const mismatch = (await handleSignIn(
      callback,
      archiveAccessEnv,
      { now: T0, keys, ...differentAccount },
      access
    ))!
    expect(cookiesOf(mismatch)['__Host-af-archive']).toBeUndefined()

    const endpoint = tokenEndpoint(
      ok({
        id_token: await idToken({ nonce: authorize.searchParams.get('nonce') }),
      })
    )
    const deps = { fetcher: endpoint.fetcher, keys, now: T0 }
    const changedAccess = (await handleSignIn(
      callback,
      archiveAccessEnv,
      deps,
      { ...access, uid: OTHER }
    ))!
    expect(cookiesOf(changedAccess)['__Host-af-archive']).toBeUndefined()
    expect(endpoint.bodies).toHaveLength(0)
    const completed = (await handleSignIn(
      callback,
      archiveAccessEnv,
      deps,
      access
    ))!
    expect(completed.headers.get('location')).toBe('/agents')
    const cookies = cookiesOf(completed)
    expect(cookies['__Host-af-signin']).toBeUndefined()
    expect(cookies['__Host-af-archive']).toBeTruthy()
    const action = new Request(`${ORIGIN}/api/high/claws/${box}/archive`, {
      headers: {
        cookie: `__Host-af-archive=${cookies['__Host-af-archive']}`,
        'cf-access-jwt-assertion': assertion,
      },
    })
    expect(await archiveFresh(action, archiveAccessEnv, UID, box, T0)).toBe(
      true
    )
    expect(await archiveFresh(action, archiveAccessEnv, OTHER, box, T0)).toBe(
      false
    )
    expect(
      await archiveFresh(action, archiveAccessEnv, UID, 'cqrs00', T0)
    ).toBe(false)
    expect(
      await archiveFresh(action, archiveAccessEnv, UID, box, T0 + 600_000)
    ).toBe(false)
    const replaced = new Request(action)
    replaced.headers.set('cf-access-jwt-assertion', 'another-access-session')
    expect(await archiveFresh(replaced, archiveAccessEnv, UID, box, T0)).toBe(
      false
    )
  })
})

describe('GET /auth/callback', () => {
  it('checks the ID token, sets the sealed session and goes back to the page', async () => {
    const { res, kc, session } = await signedIn()
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/claws')
    expect(session).toBeTruthy()
    expect(session).not.toContain('rt-1')
    const [body] = kc.bodies
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('client_id')).toBe(CLIENT_ID)
    expect(body.get('code_verifier')).toMatch(/^[\w-]{43}$/)
    expect(body.get('redirect_uri')).toBe(`${ORIGIN}/auth/callback`)

    const { identity } = await sessionOf(
      new Request(ORIGIN, {
        headers: { cookie: `__Host-af-signin=${session}` },
      }),
      env,
      { now: T0 + 1000 }
    )
    expect(identity).toEqual({
      email: 'me@example.com',
      name: 'Me Person',
      uid: UID,
      orgs: ['cqrs00'],
      amr: ['pwd', 'hwk'],
      authTime: T0 / 1000,
      issuedAt: T0 / 1000,
    })
  })

  it.each([
    ['another nonce', { nonce: 'other' }],
    ['another audience', { aud: 'cloudflare-access' }],
    ['another issuer', { iss: 'https://evil.example/realms/arcforge' }],
    ['another authorized party', { azp: 'console-account' }],
    ['no person ID', { sub: 'not-a-uuid' }],
    ['no email', { email: '' }],
  ])('refuses an ID token with %s', async (_why, claims) => {
    const { res, session } = await signedIn(claims)
    expect(res.status).toBe(400)
    expect(session).toBeUndefined()
  })

  it('refuses a token signed with another key, an expired token, a wrong state and a failed code', async () => {
    const { to, flow } = await start()
    const state = to.searchParams.get('state')!
    const nonce = to.searchParams.get('nonce')
    const other = await idToken({ nonce }, { key: otherKey })
    let res = await callback(
      flow,
      state,
      tokenEndpoint(ok({ id_token: other, refresh_token: 'r' })).fetcher
    )
    expect(res.status).toBe(400)
    const old = await idToken({ nonce }, { at: T0 - 60 * 60 * 1000 })
    res = await callback(
      flow,
      state,
      tokenEndpoint(ok({ id_token: old, refresh_token: 'r' })).fetcher
    )
    expect(res.status).toBe(400)
    const good = await idToken({ nonce })
    res = await callback(
      flow,
      'wrong',
      tokenEndpoint(ok({ id_token: good, refresh_token: 'r' })).fetcher
    )
    expect(res.status).toBe(400)
    res = await callback(
      flow,
      state,
      tokenEndpoint(() =>
        Response.json({ error: 'invalid_grant' }, { status: 400 })
      ).fetcher
    )
    expect(res.status).toBe(400)
    // No flow cookie at all (another browser): refused, and Keycloak is not called.
    const none = await handleSignIn(
      new Request(`${ORIGIN}/auth/callback?code=c&state=${state}`),
      env,
      { now: T0 }
    )
    expect(none!.status).toBe(400)
  })

  it('refuses a fresh sign-in that comes back with an old sign-in time', async () => {
    const { to, flow } = await start('to=/claws&fresh=1')
    const token = await idToken({
      nonce: to.searchParams.get('nonce'),
      auth_time: T0 / 1000 - 30 * 60,
    })
    const res = await callback(
      flow,
      to.searchParams.get('state')!,
      tokenEndpoint(ok({ id_token: token, refresh_token: 'r' })).fetcher
    )
    expect(res.status).toBe(400)
  })

  it('stops a sign-in that starts again at once because the browser kept no session', async () => {
    const { res } = await signedIn()
    expect(cookiesOf(res)['__Host-af-signin-tried']).toBe('1')
    const again = (await handleSignIn(
      new Request(`${ORIGIN}/auth/sign-in?to=/claws`, {
        headers: { cookie: '__Host-af-signin-tried=1' },
      }),
      env,
      { now: T0 + 1000 }
    ))!
    expect(again.status).toBe(400)
    // With the session kept, a new sign-in (a fresh one) still starts.
    const fresh = (await handleSignIn(
      new Request(`${ORIGIN}/auth/sign-in?to=/claws&fresh=1`, {
        headers: {
          cookie: `__Host-af-signin-tried=1; __Host-af-signin=${cookiesOf(res)['__Host-af-signin']}`,
        },
      }),
      env,
      { now: T0 + 1000 }
    ))!
    expect(fresh.status).toBe(302)
  })

  it('goes back only to a console path', async () => {
    for (const bad of [
      '//evil.example',
      'https://evil.example',
      '/\\evil.example',
    ]) {
      const { to, flow } = await start(`to=${encodeURIComponent(bad)}`)
      const token = await idToken({ nonce: to.searchParams.get('nonce') })
      const res = await callback(
        flow,
        to.searchParams.get('state')!,
        tokenEndpoint(ok({ id_token: token, refresh_token: 'r' })).fetcher
      )
      expect(res.headers.get('location')).toBe('/')
    }
  })
})

describe('the session check', () => {
  const ask = (session: string) =>
    new Request(`${ORIGIN}/api/me`, {
      headers: { cookie: `__Host-af-signin=${session}` },
    })

  it('refreshes at Keycloak every few minutes and keeps the same person', async () => {
    const { session } = await signedIn()
    const token = await idToken(
      { organization: ['cqrs00', 'cabcd1'] },
      { at: T0 + CHECK_MS }
    )
    const kc = tokenEndpoint(ok({ id_token: token, refresh_token: 'rt-2' }))
    const got = await sessionOf(ask(session), env, {
      fetcher: kc.fetcher,
      keys,
      now: T0 + CHECK_MS + 1,
    })
    expect(kc.bodies[0].get('grant_type')).toBe('refresh_token')
    expect(kc.bodies[0].get('refresh_token')).toBe('rt-1')
    expect(got.identity?.orgs).toEqual(['cabcd1', 'cqrs00'])
    // The console's own sign-in time stays: the idle clock (session.ts).
    expect(got.identity?.issuedAt).toBe(T0 / 1000)
    expect(got.cookie).toMatch(
      /^__Host-af-signin=[\w-]+; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/
    )
  })

  it('ends the console session when Keycloak ended it', async () => {
    const { session } = await signedIn()
    const kc = tokenEndpoint(() =>
      Response.json({ error: 'invalid_grant' }, { status: 400 })
    )
    const got = await sessionOf(ask(session), env, {
      fetcher: kc.fetcher,
      keys,
      now: T0 + CHECK_MS + 1,
    })
    expect(got.identity).toBeNull()
    expect(got.cookie).toMatch(/^__Host-af-signin=; .*Max-Age=0/)
  })

  it('never takes another person from a refresh', async () => {
    const { session } = await signedIn()
    const token = await idToken({ sub: OTHER }, { at: T0 + CHECK_MS })
    const got = await sessionOf(ask(session), env, {
      fetcher: tokenEndpoint(ok({ id_token: token, refresh_token: 'x' }))
        .fetcher,
      keys,
      now: T0 + CHECK_MS + 1,
    })
    expect(got.identity).toBeNull()
  })

  it('keeps the session a short while when Keycloak cannot be reached, then refuses', async () => {
    const { session } = await signedIn()
    const down = () => {
      throw new TypeError('network')
    }
    const soon = await sessionOf(ask(session), env, {
      fetcher: tokenEndpoint(down).fetcher,
      keys,
      now: T0 + CHECK_MS + 1,
    })
    expect(soon.identity?.uid).toBe(UID)
    const late = await sessionOf(ask(session), env, {
      fetcher: tokenEndpoint(() => new Response('', { status: 502 })).fetcher,
      keys,
      now: T0 + GRACE_MS + 1,
    })
    expect(late.identity).toBeNull()
  })

  it('refuses no cookie and a cookie sealed with another key', async () => {
    expect((await sessionOf(new Request(ORIGIN), env)).identity).toBeNull()
    const { session } = await signedIn()
    const other = { ...env, KEYCLOAK_CLIENT_SECRET: 'another' } as Env
    expect(
      (await sessionOf(ask(session), other, { now: T0 })).identity
    ).toBeNull()
  })

  it('asks a Keycloak that cannot be reached once a minute, not on every call', async () => {
    const { session } = await signedIn()
    const down = () => {
      throw new TypeError('network')
    }
    const first = await sessionOf(ask(session), env, {
      fetcher: tokenEndpoint(down).fetcher,
      keys,
      now: T0 + CHECK_MS + 1,
    })
    const waiting = first.cookie!.split(';')[0].split('=')[1]
    // No answer left: a call to Keycloak now would throw "no more answers".
    const next = await sessionOf(ask(waiting), env, {
      fetcher: tokenEndpoint().fetcher,
      keys,
      now: T0 + CHECK_MS + 30_000,
    })
    expect(next.identity?.uid).toBe(UID)
    const kc = tokenEndpoint(down)
    await sessionOf(ask(waiting), env, {
      fetcher: kc.fetcher,
      keys,
      now: T0 + CHECK_MS + 61_000,
    })
    expect(kc.bodies).toHaveLength(1)
  })

  it('never takes a flow cookie as a session', async () => {
    const { flow } = await start()
    expect((await sessionOf(ask(flow), env, { now: T0 })).identity).toBeNull()
  })
})

describe('the API and the pages', () => {
  it('uses the customer session for deletion freshness without Staff factors or audience', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(T0)
    try {
      for (const amr of [['pwd'], ['pwd', 'otp'], ['hwk']]) {
        const { session } = await signedIn({ amr })
        const ready = await handleApi(
          new Request(ORIGIN + '/api/high/ready?to=/claws', {
            headers: { cookie: '__Host-af-signin=' + session },
          }),
          { ...env, BOX_REMOVALS: 'on', STEP_UP_AUD: undefined },
          {
            directory: null,
            signIn: { now: T0, keys },
          }
        )
        expect(ready.status).toBe(302)
        expect(ready.headers.get('location')).toBe('/claws')
      }
      const { session } = await signedIn({
        amr: ['pwd', 'otp'],
        auth_time: T0 / 1000 - 20 * 60,
      })
      const stale = await handleApi(
        new Request(ORIGIN + '/api/high/ready?to=/claws', {
          headers: { cookie: '__Host-af-signin=' + session },
        }),
        { ...env, BOX_REMOVALS: 'on' },
        { directory: null, signIn: { now: T0, keys } }
      )
      expect(stale.status).toBe(302)
      const fresh = new URL(stale.headers.get('location')!, ORIGIN)
      expect(fresh.pathname).toBe('/auth/sign-in')
      expect(fresh.searchParams.get('fresh')).toBe('1')
    } finally {
      clock.mockRestore()
    }
  })

  it('answers 401 with no console sign-in, and checks staff paths with Access', async () => {
    const none = await handleApi(new Request(`${ORIGIN}/api/me`), env, {
      directory: null,
    })
    expect(none.status).toBe(401)
    expect(await none.json()).toEqual({ error: 'not signed in' })
    // A console sign-in does not open a staff path: that needs Access.
    const { session } = await signedIn()
    const staff = await handleApi(
      new Request(`${ORIGIN}/api/staff/accounts`, {
        headers: { cookie: `__Host-af-signin=${session}` },
      }),
      env,
      { directory: null }
    )
    expect(staff.status).toBe(401)
    expect(await staff.json()).toEqual({
      error: 'not signed in',
      reason: 'access',
    })
  })

  it('requires a fresh login for idle desktop visits and preserves the API idle response', async () => {
    const path = '/api/desktop/ubuntu/guide'
    const visit = (accept: string, target = env) =>
      handleApi(new Request(ORIGIN + path, { headers: { accept } }), target, {
        verify: async () => ({
          uid: UID,
          email: 'member@example.test',
          name: 'Member',
          orgs: [],
          issuedAt: Date.now() / 1000 - 3700,
        }),
      })
    const res = await visit('text/html')
    expect(res.status).toBe(302)
    expect(res.headers.has('set-cookie')).toBe(false)
    const login = new URL(res.headers.get('location')!, ORIGIN)
    expect(login.searchParams.get('to')).toBe(path)
    const { to } = await start(login.searchParams.toString())
    expect(to.searchParams.get('prompt')).toBe('login')
    const access = await visit('text/html', archiveAccessEnv)
    expect(access.headers.get('location')).toBe('/auth/sign-out')
    const api = await visit('application/json')
    expect(api.status).toBe(401)
    expect(await api.json()).toEqual({ error: 'idle' })
  })

  it('resumes a copied installer link after sign-in without redirecting ordinary API calls', async () => {
    const path = '/api/desktop/windows/download'
    const res = await worker.fetch(
      new Request(ORIGIN + path + '?to=ignored', {
        headers: { accept: 'text/html' },
      }),
      env
    )
    expect(res.status).toBe(302)
    const login = new URL(res.headers.get('location')!, ORIGIN)
    expect(login.pathname).toBe('/auth/sign-in')
    expect(login.searchParams.get('fresh')).toBe('1')
    const { res: callback } = await signedIn(
      { auth_time: T0 / 1000 },
      login.searchParams.toString()
    )
    expect(callback.headers.get('location')).toBe(path)
    expect((await worker.fetch(new Request(ORIGIN + path), env)).status).toBe(
      401
    )
  })

  it('sends a page visit with no session to the sign-in, and serves public pages', async () => {
    const html = { accept: 'text/html' }
    const page = await worker.fetch(
      new Request(`${ORIGIN}/claws?x=1`, { headers: html }),
      env
    )
    expect(page.status).toBe(302)
    expect(page.headers.get('location')).toBe(
      '/auth/sign-in?to=%2Fclaws%3Fx%3D1'
    )
    for (const path of [
      '/buy',
      '/buy/status',
      '/assets/app.js',
      '/favicon.svg',
    ]) {
      const res = await worker.fetch(
        new Request(`${ORIGIN}${path}`, { headers: html }),
        env
      )
      expect(res.status, path).toBe(200)
    }
    const { session } = await signedIn()
    // The page visit reads the real clock; hold it at the sign-in time so
    // the session does not expire as the calendar moves on.
    vi.useFakeTimers({ toFake: ['Date'], now: T0 })
    try {
      const ok = await worker.fetch(
        new Request(`${ORIGIN}/claws`, {
          headers: { ...html, cookie: `__Host-af-signin=${session}` },
        }),
        env
      )
      expect(ok.status).toBe(200)
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns to the same ticket link after sign-in', async () => {
    const link = '/support?account=cqrs00&ticket=sa00000000'
    const gate = await worker.fetch(
      new Request(`${ORIGIN}${link}`, { headers: { accept: 'text/html' } }),
      env
    )
    expect(gate.status).toBe(302)
    const target = new URL(gate.headers.get('location')!, ORIGIN)
    const { res } = await signedIn({}, target.search.slice(1))
    expect(res.headers.get('location')).toBe(link)
  })

  it('sends the sign-out trip on when the session already ended', async () => {
    const res = await handleApi(
      new Request(`${ORIGIN}/api/me/account/end`),
      env,
      { directory: null }
    )
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/auth/signed-out')
  })
})
