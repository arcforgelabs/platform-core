import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleApi, type Env } from './index'

const ORIGIN = 'https://platform.example'
const HOUR = 60 * 60 * 1000
const T0 = Date.UTC(2026, 10, 24, 9)

const env = {
  ASSETS: {} as Fetcher,
  CLAWS: { get: async () => '[]' } as unknown as KVNamespace,
  ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
  ACCESS_AUD: 'aud',
  CONSOLE_ORIGIN: ORIGIN,
  KEYCLOAK_CLIENT_SECRET: 'fixture-secret',
} as unknown as Env

afterEach(() => vi.useRealTimers())

// The browser: its cookies, and the Access sign-in time (token iat).
function browser(signedInAt = T0) {
  let cookie = ''
  let iat = signedInAt / 1000
  async function call(path: string, use = false) {
    const headers: Record<string, string> = { cookie }
    if (use) headers['x-af-use'] = '1'
    const res = await handleApi(
      new Request(`${ORIGIN}${path}`, { headers }),
      env,
      {
        verify: async () => ({
          email: 'me@example.com',
          name: 'me',
          uid: '11111111-1111-4111-8111-111111111111',
          orgs: [],
          issuedAt: iat,
        }),
        directory: null,
      }
    )
    for (const line of (
      res.headers as unknown as { getSetCookie(): string[] }
    ).getSetCookie())
      if (line.startsWith('__Host-af-session=')) cookie = line.split(';')[0]
    return res
  }
  return {
    call,
    use: () => call('/api/session', true),
    signInAgain: (at: number) => void (iat = at / 1000),
  }
}

const at = (ms: number) => vi.useFakeTimers({ now: ms, toFake: ['Date'] })

describe('the console signs out after 1 hour with no use', () => {
  it('lets a new sign-in in, and says how long is left', async () => {
    at(T0 + 10 * 60 * 1000)
    const b = browser()
    const res = await b.use()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ leftSeconds: 3600 })
  })

  it('answers idle after 1 hour with no use, on every route', async () => {
    at(T0)
    const b = browser()
    await b.use()
    at(T0 + HOUR + 1000)
    for (const path of ['/api/me/claws', '/api/session']) {
      const res = await b.call(path, path === '/api/session')
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'idle' })
    }
  })

  it('keeps the session while the person uses the page', async () => {
    at(T0)
    const b = browser()
    for (let m = 50; m <= 300; m += 50) {
      at(T0 + m * 60 * 1000)
      expect((await b.use()).status).toBe(200)
    }
  })

  it('does not count calls the page makes by itself as use', async () => {
    at(T0)
    const b = browser()
    await b.use()
    at(T0 + 50 * 60 * 1000)
    expect((await b.call('/api/me/claws')).status).toBe(200)
    at(T0 + HOUR + 1000)
    expect((await b.call('/api/me/claws')).status).toBe(401)
  })

  it('treats an old Access sign-in with no clock as idle, and a new sign-in as fresh', async () => {
    at(T0 + 2 * HOUR)
    const b = browser()
    expect((await b.call('/api/me/claws')).status).toBe(401)
    b.signInAgain(T0 + 2 * HOUR)
    expect((await b.call('/api/me/claws')).status).toBe(200)
  })

  it('lets the sign-out trip through after an idle answer', async () => {
    at(T0 + 2 * HOUR)
    const b = browser()
    const res = await b.call('/api/me/account/end')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/auth/signed-out')
  })
})
