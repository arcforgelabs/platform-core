import { describe, expect, it } from 'vitest'
import worker, { type Env } from './index'

const ORIGIN = 'https://platform.example'
const ISSUER = 'https://accounts.example/realms/arcforge'
const TEAM = 'https://team.cloudflareaccess.com'

const env = (issuer: string | undefined = ISSUER): Env =>
  ({
    ASSETS: { fetch: async () => new Response('page') } as unknown as Fetcher,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: ORIGIN,
    KEYCLOAK_ISSUER: issuer,
  }) as unknown as Env

const get = (path: string, e = env(), method = 'GET') =>
  worker.fetch(new Request(`${ORIGIN}${path}`, { method }), e)

function cleared(res: Response): string[] {
  return (res.headers as unknown as { getSetCookie(): string[] })
    .getSetCookie()
    .filter((c) => c.includes('Max-Age=0; HttpOnly; Secure'))
    .filter((c) => c.includes('; Path=/;') && !c.includes('Domain'))
    .map((c) => c.split('=')[0])
}

// Access logout on the console, then the console. No team-domain page: it
// showed "Failed to log out." (25 Nov 2026).
const accessOut = `/cdn-cgi/access/logout?returnTo=${encodeURIComponent(
  `${ORIGIN}/`
)}`

describe('sign out', () => {
  it('ends the Keycloak session first, on the Arc Forge pages', async () => {
    const res = await get('/auth/sign-out')
    expect(res.status).toBe(302)
    const to = new URL(res.headers.get('location')!)
    expect(`${to.origin}${to.pathname}`).toBe(
      `${ISSUER}/protocol/openid-connect/logout`
    )
    expect(Object.fromEntries(to.searchParams)).toEqual({
      client_id: 'console-account',
      post_logout_redirect_uri: `${ORIGIN}/auth/signed-out`,
    })
    expect(cleared(res)).toEqual([
      '__Host-af-account',
      '__Host-af-account-flow',
      '__Host-af-archive',
      '__Host-af-session',
      '__Host-af-signin-flow',
      '__Host-af-signin-tried',
      '__Host-af-signin',
    ])
  })

  it('with the Worker secret, ends Keycloak from the Worker (no "sign out?" page)', async () => {
    const res = await get('/auth/sign-out', {
      ...env(),
      KEYCLOAK_CLIENT_SECRET: 'secret',
    } as Env)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/api/me/account/end')
    expect(cleared(res)).toContain('__Host-af-session')
    // The trip still needs the console sign-in; the last step clears it.
    expect(cleared(res)).not.toContain('__Host-af-signin')
  })

  it('then ends Access on the console only, and opens the console', async () => {
    const res = await get('/auth/signed-out')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(accessOut)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('ends only Access when there is no Keycloak issuer', async () => {
    const res = await get('/auth/sign-out', env(''))
    expect(res.headers.get('location')).toBe(accessOut)
  })

  it('takes only GET, and leaves other /auth/ paths to the page', async () => {
    expect((await get('/auth/sign-out', env(), 'POST')).status).toBe(405)
    expect(await (await get('/auth/other')).text()).toBe('page')
  })
})
