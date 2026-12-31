import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleApi, type Env } from '../index'

const ME = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const ORIGIN = 'https://platform.example'
const ISSUER = 'https://accounts.example/realms/arcforge'

afterEach(() => vi.unstubAllGlobals())

const env = (secret = 'fixture-secret'): Env =>
  ({
    ASSETS: {} as Fetcher,
    CLAWS: { get: async () => '[]' } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: ORIGIN,
    KEYCLOAK_ISSUER: ISSUER,
    KEYCLOAK_CLIENT_SECRET: secret,
  }) as unknown as Env

function call(
  path: string,
  init: RequestInit = {},
  opts: { uid?: string; e?: Env } = {}
) {
  return handleApi(new Request(`${ORIGIN}${path}`, init), opts.e ?? env(), {
    verify: async () => ({
      email: 'me@example.com',
      name: 'me',
      uid: opts.uid ?? ME,
      orgs: [],
    }),
    directory: null,
  })
}

function jwt(sub: string) {
  const b = (o: unknown) =>
    btoa(JSON.stringify(o))
      .replace(/=+$/, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
  return `${b({ alg: 'none' })}.${b({ sub })}.sig`
}

// A cookie header from Set-Cookie lines (name=value only).
function jar(res: Response, prev = ''): string {
  const out = new Map(
    prev
      .split('; ')
      .filter(Boolean)
      .map((c) => c.split('=') as [string, string])
  )
  for (const line of (
    res.headers as unknown as { getSetCookie(): string[] }
  ).getSetCookie()) {
    const [pair] = line.split(';')
    const [k, ...v] = pair.split('=')
    if (v.join('=') === '') out.delete(k)
    else out.set(k, v.join('='))
  }
  return [...out].map(([k, v]) => `${k}=${v}`).join('; ')
}

// Start, then come back from Keycloak with a code for `sub`.
async function signIn(sub = ME, start = '/api/me/account/connect') {
  const seen: { url: string; body?: string }[] = []
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), body: init?.body?.toString() })
      return Response.json({
        access_token: jwt(sub),
        refresh_token: 'fixture-refresh',
        expires_in: 300,
      })
    }
  )
  const go = await call(start)
  const to = new URL(go.headers.get('location')!)
  const cookies = jar(go)
  const back = await call(
    `/api/me/account/done?state=${to.searchParams.get('state')}&code=abc`,
    { headers: { cookie: cookies } }
  )
  return { go, to, back, seen, cookies: jar(back, cookies) }
}

function identityRead(url: string) {
  if (url.endsWith('/credentials'))
    return Response.json([
      {
        userCredentialMetadatas: [
          { credential: { id: 'p', type: 'password' } },
          {
            credential: {
              id: '9d2f6a1e-0c4b-4f7a-8e3d-1b5c7a9e2f40',
              type: 'otp',
            },
          },
        ],
      },
    ])
  if (url.endsWith('/linked-accounts'))
    return Response.json([
      { providerAlias: 'google', connected: false },
      { providerAlias: 'github', connected: true },
    ])
  if (url.endsWith('/sessions/devices'))
    return Response.json([
      {
        sessions: [
          { id: 's1', current: false },
          { id: 's2', current: true },
        ],
      },
    ])
  return Response.json({})
}

describe('the account page acts as the person', () => {
  it('starts a silent PKCE sign-in to the public account client', async () => {
    const res = await call('/api/me/account/connect')
    expect(res.status).toBe(302)
    const to = new URL(res.headers.get('location')!)
    expect(`${to.origin}${to.pathname}`).toBe(
      `${ISSUER}/protocol/openid-connect/auth`
    )
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      client_id: 'console-account',
      redirect_uri: `${ORIGIN}/api/me/account/done`,
      response_type: 'code',
      login_hint: 'me@example.com',
      prompt: 'none',
      code_challenge_method: 'S256',
    })
    const cookie = (
      res.headers as unknown as { getSetCookie(): string[] }
    ).getSetCookie()[0]
    expect(cookie).toMatch(/^__Host-af-account-flow=/)
    expect(cookie).toContain('HttpOnly; Secure; SameSite=Lax')
  })

  it('takes the code with the verifier, no secret, and keeps the token sealed', async () => {
    const { back, seen, cookies } = await signIn()
    expect(back.status).toBe(302)
    expect(back.headers.get('location')).toBe('/settings/security')
    const form = new URLSearchParams(seen[0].body)
    expect(form.get('client_id')).toBe('console-account')
    expect(form.get('code_verifier')).toBeTruthy()
    expect(form.has('client_secret')).toBe(false)
    expect(cookies).toContain('__Host-af-account=')
    expect(cookies).not.toContain(jwt(ME))
  })

  it('comes back to General from a name change or a start there', async () => {
    const name = await signIn(ME, '/api/me/account/action?add=name')
    expect(name.back.headers.get('location')).toBe('/settings/general')
    const general = await signIn(ME, '/api/me/account/connect?from=general')
    expect(general.back.headers.get('location')).toBe('/settings/general')
    const other = await signIn(ME, '/api/me/account/connect?from=elsewhere')
    expect(other.back.headers.get('location')).toBe('/settings/security')
  })

  it('refuses a token for another person and ends that Keycloak session', async () => {
    const { back, cookies, seen } = await signIn(OTHER)
    expect(back.headers.get('location')).toBe(
      '/settings/security?done=other-person'
    )
    expect(cookies).not.toContain('__Host-af-account=')
    const logout = seen.find(
      (c) => c.url === `${ISSUER}/protocol/openid-connect/logout`
    )
    expect(Object.fromEntries(new URLSearchParams(logout?.body))).toEqual({
      client_id: 'console-account',
      refresh_token: 'fixture-refresh',
    })
  })

  it('refuses a callback after the console user changes before exchanging its code', async () => {
    const go = await call('/api/me/account/action?add=password')
    const state = new URL(go.headers.get('location')!).searchParams.get('state')
    const exchange = vi.fn()
    vi.stubGlobal('fetch', exchange)
    const result = await call(
      '/api/me/account/done?state=' + state + '&code=x',
      { headers: { cookie: jar(go) } },
      { uid: OTHER }
    )
    expect(result.headers.get('location')).toBe('/settings/security?done=error')
    expect(exchange).not.toHaveBeenCalled()
  })

  it('refuses a return with the wrong state', async () => {
    const go = await call('/api/me/account/connect')
    const back = await call('/api/me/account/done?state=forged&code=abc', {
      headers: { cookie: jar(go) },
    })
    expect(back.headers.get('location')).toBe('/settings/security?done=error')
  })

  it('asks on the sign-in page once when there is no Keycloak session', async () => {
    const go = await call('/api/me/account/action?add=passkey')
    const state = new URL(go.headers.get('location')!).searchParams.get('state')
    const again = await call(
      `/api/me/account/done?state=${state}&error=login_required`,
      { headers: { cookie: jar(go) } }
    )
    const to = new URL(again.headers.get('location')!)
    expect(to.searchParams.has('prompt')).toBe(false)
    expect(to.searchParams.get('kc_action')).toBe(
      'webauthn-register-passwordless'
    )
  })

  it('comes back to the page, not the sign-in page, when only opening it finds no Keycloak session', async () => {
    const go = await call('/api/me/account/connect')
    const state = new URL(go.headers.get('location')!).searchParams.get('state')
    const back = await call(
      `/api/me/account/done?state=${state}&error=login_required`,
      { headers: { cookie: jar(go) } }
    )
    expect(back.headers.get('location')).toBe('/settings/security?done=sign-in')
  })

  it('opens the sign-in page when the person asks', async () => {
    const res = await call('/api/me/account/connect?ask=1')
    const to = new URL(res.headers.get('location')!)
    expect(to.searchParams.has('prompt')).toBe(false)
    expect(to.searchParams.get('login_hint')).toBe('me@example.com')
  })

  it('starts each change as a Keycloak action, and nothing else', async () => {
    const { cookies } = await signIn()
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
      identityRead(String(input))
    )
    const want: Record<string, string> = {
      'add=name': 'UPDATE_PROFILE',
      'add=password': 'UPDATE_PASSWORD',
      'add=code-app': 'CONFIGURE_TOTP',
      'add=recovery-codes': 'CONFIGURE_RECOVERY_AUTHN_CODES',
      'add=passkey': 'webauthn-register-passwordless',
      'remove=9d2f6a1e-0c4b-4f7a-8e3d-1b5c7a9e2f40':
        'delete_credential:9d2f6a1e-0c4b-4f7a-8e3d-1b5c7a9e2f40',
      'link=google': 'idp_link:google',
    }
    for (const [q, kc] of Object.entries(want)) {
      const res = await call(`/api/me/account/action?${q}`, {
        headers: { cookie: cookies },
      })
      expect(
        new URL(res.headers.get('location')!).searchParams.get('max_age')
      ).toBe('0')
      const target = new URL(res.headers.get('location')!).searchParams.get(
        'claims'
      )
      expect(JSON.parse(target!)).toEqual({
        id_token: { sub: { essential: true, value: ME } },
      })
      expect(
        new URL(res.headers.get('location')!).searchParams.get('kc_action')
      ).toBe(kc)
    }
    for (const bad of [
      'add=delete_credential',
      'link=../x',
      'add=passkey&link=google',
      '',
    ]) {
      expect((await call(`/api/me/account/action?${bad}`)).status).toBe(400)
    }
  })

  it('shows the result of an action on the console page', async () => {
    const go = await call('/api/me/account/action?add=password')
    const state = new URL(go.headers.get('location')!).searchParams.get('state')
    vi.stubGlobal('fetch', async () =>
      Response.json({ access_token: jwt(ME), expires_in: 300 })
    )
    const back = await call(
      `/api/me/account/done?state=${state}&code=x&kc_action_status=cancelled`,
      { headers: { cookie: jar(go) } }
    )
    expect(back.headers.get('location')).toBe(
      '/settings/security?done=cancelled'
    )
  })

  it('reads the overview with the person’s token and drops credential data', async () => {
    const { cookies } = await signIn()
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input)
        asked.push(`${new Headers(init?.headers).get('authorization')} ${u}`)
        if (u.endsWith('/account'))
          return Response.json({
            email: 'me@example.com',
            firstName: 'Me',
            lastName: 'Person',
          })
        if (u.endsWith('/credentials'))
          return Response.json([
            {
              type: 'webauthn-passwordless',
              userCredentialMetadatas: [
                {
                  credential: {
                    id: 'c1',
                    type: 'webauthn-passwordless',
                    userLabel: 'Laptop',
                    createdDate: 5,
                    credentialData: '{"publicKey":"x"}',
                  },
                },
              ],
            },
          ])
        if (u.endsWith('/sessions/devices'))
          return Response.json([
            {
              os: 'Linux',
              browser: 'Firefox',
              sessions: [
                {
                  id: 's1',
                  ipAddress: '1.2.3.4',
                  started: 1795000000,
                  lastAccess: 1795560000,
                  current: true,
                },
              ],
            },
          ])
        return Response.json([
          { providerAlias: 'google', displayName: 'Google', connected: false },
        ])
      }
    )
    const res = await call('/api/me/account', { headers: { cookie: cookies } })
    expect(res.status).toBe(200)
    expect(
      asked.every((a) => a.startsWith(`Bearer ${jwt(ME)} ${ISSUER}/account`))
    ).toBe(true)
    expect(await res.json()).toEqual({
      profile: { email: 'me@example.com', firstName: 'Me', lastName: 'Person' },
      methods: [
        {
          id: 'c1',
          type: 'webauthn-passwordless',
          label: 'Laptop',
          created: 5,
        },
      ],
      sessions: [
        {
          id: 's1',
          device: 'Firefox on Linux',
          ip: '1.2.3.4',
          // Keycloak's seconds become milliseconds.
          started: 1795000000000,
          lastAccess: 1795560000000,
          current: true,
        },
      ],
      linked: [
        { alias: 'google', name: 'Google', connected: false, username: '' },
      ],
    })
  })

  it('asks to sign in again with no token, or another person’s token', async () => {
    const none = await call('/api/me/account')
    expect(none.status).toBe(401)
    expect(await none.json()).toEqual({
      error: 'sign in again',
      connect: '/api/me/account/connect',
    })
    const { cookies } = await signIn()
    const other = await call(
      '/api/me/account',
      { headers: { cookie: cookies } },
      { uid: OTHER }
    )
    expect(other.status).toBe(401)
  })

  it('signs out a device and unlinks a provider from the console page only', async () => {
    const { cookies } = await signIn()
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'GET') return identityRead(String(input))
        asked.push(`${init?.method} ${String(input)}`)
        return new Response(null, { status: 204 })
      }
    )
    const post = (path: string, body: unknown, origin = ORIGIN) => {
      const text = JSON.stringify(body)
      return call(path, {
        method: 'POST',
        body: text,
        headers: {
          cookie: cookies,
          origin,
          'content-type': 'application/json',
          'content-length': String(text.length),
        },
      })
    }
    expect((await post('/api/me/account/sign-out', { id: 's2' })).status).toBe(
      404
    )
    expect((await post('/api/me/account/sign-out', { id: 's1' })).status).toBe(
      200
    )
    expect(
      (await post('/api/me/account/unlink', { alias: 'github' })).status
    ).toBe(200)
    expect(asked).toEqual([
      `DELETE ${ISSUER}/account/sessions/s1`,
      `DELETE ${ISSUER}/account/linked-accounts/github`,
    ])
    expect(
      (await post('/api/me/account/unlink', { alias: '../x' })).status
    ).toBe(400)
    expect(
      (
        await post(
          '/api/me/account/sign-out',
          { id: 's1' },
          'https://evil.example'
        )
      ).status
    ).toBe(403)
  })

  it('is not found until the Keycloak bindings exist', async () => {
    const res = await call('/api/me/account/connect', {}, { e: env('') })
    expect(res.status).toBe(404)
  })
})

describe('the sign-out trip ends the Keycloak session from the Worker', () => {
  const logoutAt = `${ISSUER}/protocol/openid-connect/logout`

  it('gets the refresh token silently and logs out with it, with no "sign out?" page', async () => {
    const { to, back, seen } = await signIn(ME, '/api/me/account/end')
    expect(to.searchParams.get('prompt')).toBe('none')
    expect(back.status).toBe(302)
    expect(back.headers.get('location')).toBe(`${ORIGIN}/auth/signed-out`)
    const logout = seen.find((c) => c.url === logoutAt)
    expect(Object.fromEntries(new URLSearchParams(logout?.body))).toEqual({
      client_id: 'console-account',
      refresh_token: 'fixture-refresh',
    })
  })

  it("ends another person's Keycloak session too", async () => {
    const { back, seen } = await signIn(OTHER, '/api/me/account/end')
    expect(back.headers.get('location')).toBe(`${ORIGIN}/auth/signed-out`)
    expect(seen.some((c) => c.url === logoutAt)).toBe(true)
  })

  it('goes on to the Access sign-out when Keycloak has no session', async () => {
    const go = await call('/api/me/account/end')
    const state = new URL(go.headers.get('location')!).searchParams.get('state')
    const back = await call(
      `/api/me/account/done?state=${state}&error=login_required`,
      { headers: { cookie: jar(go) } }
    )
    expect(back.headers.get('location')).toBe(`${ORIGIN}/auth/signed-out`)
  })

  it("uses Keycloak's logout page with the ID token when the Worker logout fails", async () => {
    const go = await call('/api/me/account/end')
    const state = new URL(go.headers.get('location')!).searchParams.get('state')
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
      String(input) === logoutAt
        ? new Response(null, { status: 500 })
        : Response.json({ refresh_token: 'r', id_token: 'fixture-id' })
    )
    const back = await call(`/api/me/account/done?state=${state}&code=abc`, {
      headers: { cookie: jar(go) },
    })
    const to = new URL(back.headers.get('location')!)
    expect(`${to.origin}${to.pathname}`).toBe(logoutAt)
    expect(Object.fromEntries(to.searchParams)).toEqual({
      client_id: 'console-account',
      post_logout_redirect_uri: `${ORIGIN}/auth/signed-out`,
      id_token_hint: 'fixture-id',
    })
  })
})
