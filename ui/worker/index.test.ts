import { describe, expect, it } from 'vitest'
import { AccessError } from './access'
import worker, { handleApi, type Env } from './index'
import { installation } from './installation'
import type { AccountsDirectory } from './keycloak'

const kv = (value: string | null) =>
  ({ get: async () => value }) as unknown as KVNamespace
const env = (claws: string | null = null): Env => ({
  ASSETS: {} as Fetcher,
  CLAWS: kv(claws),
  ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
  ACCESS_AUD: 'aud',
})
const UID = '154503e8-c46d-48e2-80f3-a6e05ee4278b'
const signedIn = async () => ({
  email: 'sam@acme.example',
  name: 'sam',
  uid: UID,
  orgs: ['c7k2mq'],
})
const signedOut = async () => {
  throw new AccessError('no token')
}
const get = (path: string, method = 'GET') =>
  new Request(`https://console.example${path}`, { method })

describe('handleApi', () => {
  it('answers 401 when Access did not sign the request', async () => {
    const res = await handleApi(get('/api/me'), env(), { verify: signedOut })
    expect(res.status).toBe(401)
  })

  it('returns the signed-in person', async () => {
    const res = await handleApi(get('/api/me'), env(), { verify: signedIn })
    expect(await res.json()).toEqual({
      email: 'sam@acme.example',
      name: 'sam',
      firstName: null,
      payAsYouGo: true,
      uid: UID,
      secondStep: null,
      accountsUrl: null,
      staff: false,
      staffRole: null,
      accounts: [],
      supportDesk: null,
      supportChat: null,
    })
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('says whether this sign-in used a second step', async () => {
    const me = async (amr: string[]) =>
      (
        (await (
          await handleApi(get('/api/me'), env(), {
            verify: async () => ({ ...(await signedIn()), amr }),
          })
        ).json()) as { secondStep: boolean | null }
      ).secondStep
    expect(await me(['pwd'])).toBe(false)
    expect(await me(['pwd', 'otp'])).toBe(true)
    expect(await me(['pwd', 'hwk'])).toBe(true)
  })

  it("returns only that person's claws", async () => {
    const claws = JSON.stringify([
      {
        name: 'acme',
        label: 'Acme',
        hostname: 'acme.arcforge.space',
        email_domains: ['acme.example'],
      },
      {
        name: 'other',
        label: 'Other',
        hostname: 'other.arcforge.space',
        emails: ['x@other.example'],
      },
    ])
    const res = await handleApi(get('/api/me/claws'), env(claws), {
      verify: signedIn,
    })
    const body = (await res.json()) as { claws: { name: string }[] }
    expect(body.claws.map((c) => c.name)).toEqual(['acme'])
  })

  it('adds the Arc Forge sign-in boxes the person is on', async () => {
    const claws = JSON.stringify([
      {
        name: 'c7k2mq',
        label: 'Main',
        hostname: 'c7k2mq.arcforge.space',
        account: 'c7k2mq',
      },
      {
        name: 'b23456',
        label: 'Sales',
        hostname: 'b23456.arcforge.space',
        account: 'c7k2mq',
      },
      {
        name: 'b99999',
        label: 'Elsewhere',
        hostname: 'b99999.arcforge.space',
        account: 'c9zzzz',
      },
    ])
    const directory = {
      accountsOf: async () => [{ id: 'c7k2mq', name: 'Acme', role: 'member' }],
      inGroup: async () => false,
      boxUsers: async (_account: string, box: string) =>
        box === 'b23456'
          ? [{ uid: UID, email: 'a@acme.example', level: 'operate' }]
          : [],
    } as unknown as AccountsDirectory
    const res = await handleApi(get('/api/me/claws'), env(claws), {
      verify: signedIn,
      directory,
    })
    const body = (await res.json()) as { claws: { name: string }[] }
    expect(body.claws.map((c) => c.name)).toEqual(['b23456'])
  })

  it('lists accounts with live roles from the directory', async () => {
    const directory = {
      accountsOf: async (uid: string) =>
        uid === UID ? [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }] : [],
    } as unknown as AccountsDirectory
    const res = await handleApi(get('/api/me'), env(), {
      verify: signedIn,
      directory,
    })
    expect(((await res.json()) as { accounts: unknown }).accounts).toEqual([
      { id: 'c7k2mq', name: 'Acme', role: 'owner' },
    ])
  })

  it('gives the name from Settings, General, exactly as written', async () => {
    const directory = {
      accountsOf: async () => [],
      nameOf: async () => ({ first: 'JoRdan 3rd', last: "O'Neil" }),
    } as unknown as AccountsDirectory
    const res = await handleApi(get('/api/me'), env(), {
      verify: signedIn,
      directory,
    })
    expect(await res.json()).toMatchObject({
      name: "JoRdan 3rd O'Neil",
      firstName: 'JoRdan 3rd',
    })
  })

  it('marks a member of the Arc Forge account as staff and puts it first', async () => {
    const directory = {
      accountsOf: async () => [
        { id: 'c7k2mq', name: 'Acme', role: 'owner' },
        {
          id: installation.staffAccount,
          name: `Arc Forge (${installation.staffAccount})`,
          role: 'member',
        },
      ],
      roleOf: async () => 'member',
      inGroup: async (_a: string, _u: string, path: string) =>
        path === 'staff/support',
    } as unknown as AccountsDirectory
    const me = async (STAFF_ACCOUNT_ID?: string) =>
      (await (
        await handleApi(
          get('/api/me'),
          { ...env(), STAFF_ACCOUNT_ID },
          {
            verify: signedIn,
            directory,
          }
        )
      ).json()) as {
        staff: boolean
        staffRole: string | null
        accounts: { id: string }[]
      }
    const staff = await me(installation.staffAccount)
    expect(staff.staff).toBe(true)
    expect(staff.staffRole).toBe('support')
    expect(staff.accounts.map((a) => a.id)).toEqual([
      installation.staffAccount,
      'c7k2mq',
    ])
    const unset = await me()
    expect(unset.staff).toBe(false)
    expect(unset.staffRole).toBe(null)
    expect(unset.accounts.map((a) => a.id)).toEqual([
      'c7k2mq',
      installation.staffAccount,
    ])
    expect((await me('c9zzzz')).staff).toBe(false)
  })

  const write = (init: RequestInit & { headers?: Record<string, string> }) =>
    new Request('https://console.example/api/accounts', {
      method: 'POST',
      body: '{}',
      ...init,
      headers: {
        origin: 'https://console.example',
        'content-type': 'application/json',
        ...init.headers,
      },
    })
  const consoleEnv = { ...env(), CONSOLE_ORIGIN: 'https://console.example' }

  it('refuses a write from another page', async () => {
    for (const origin of ['https://evil.example', ''])
      expect(
        (
          await handleApi(write({ headers: { origin } }), consoleEnv, {
            verify: signedIn,
          })
        ).status
      ).toBe(403)
  })

  it('refuses a write when the console origin is not set', async () => {
    const res = await handleApi(write({}), env(), { verify: signedIn })
    expect(res.status).toBe(403)
  })

  it('refuses a write that is not JSON or is too large', async () => {
    const form = write({
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    })
    expect(
      (await handleApi(form, consoleEnv, { verify: signedIn })).status
    ).toBe(415)
    const big = write({ headers: { 'content-length': String(9 * 1024) } })
    expect(
      (await handleApi(big, consoleEnv, { verify: signedIn })).status
    ).toBe(413)
  })

  it('refuses other methods', async () => {
    const res = await handleApi(write({ method: 'PATCH' }), consoleEnv, {
      verify: signedIn,
    })
    expect(res.status).toBe(405)
  })

  it('answers 404 to a good write no route owns', async () => {
    const res = await handleApi(write({}), consoleEnv, { verify: signedIn })
    expect(res.status).toBe(404)
  })

  it('answers 404 for an unknown route', async () => {
    const res = await handleApi(get('/api/nope'), env(), { verify: signedIn })
    expect(res.status).toBe(404)
  })
})

describe('fetch', () => {
  // A page from the asset store, as Cloudflare sends it: immutable headers.
  const assets = {
    fetch: async () => Response.redirect('https://console.example/', 302),
  } as unknown as Fetcher
  const page = async () => {
    const res = await worker.fetch(get('/claws'), { ...env(), ASSETS: assets })
    return res.headers
  }

  it('lets only the support desk frame only its own staff page', async () => {
    const desk = { CHATWOOT_URL: 'https://support.arcforge.au' }
    const at = async (path: string, extra = {}) =>
      (
        await worker.fetch(get(path), {
          ...env(),
          ...extra,
          ASSETS: assets,
        })
      ).headers
    const panel = await at('/desk-panel', desk)
    expect(panel.get('content-security-policy')).toContain(
      'frame-ancestors https://support.arcforge.au'
    )
    expect(panel.get('x-frame-options')).toBe(null)
    for (const h of [
      await at('/claws', desk),
      await at('/desk-panel/x', desk),
      await at('/staff', desk),
      await at('/desk-panel'),
    ]) {
      expect(h.get('content-security-policy')).toContain(
        "frame-ancestors 'none'"
      )
      expect(h.get('x-frame-options')).toBe('DENY')
    }
    // The widget's script and frame, on every page.
    const csp = (await at('/claws', desk)).get('content-security-policy')!
    expect(csp).toContain(
      "script-src 'self' https://support.arcforge.au/packs/js/sdk.js "
    )
    expect(csp).toContain('frame-src https://support.arcforge.au ')
    expect((await at('/claws')).get('content-security-policy')).not.toContain(
      'support.arcforge.au'
    )
    // The buy page keeps its Turnstile with the desk on.
    const buy = (await at('/buy', desk)).get('content-security-policy')!
    expect(buy).toMatch(/script-src [^;]*https:\/\/challenges\.cloudflare\.com/)
    expect(buy).toMatch(/frame-src [^;]*https:\/\/challenges\.cloudflare\.com/)
    expect(buy).toMatch(/frame-src [^;]*https:\/\/support\.arcforge\.au/)
  })

  it('serves a staff sign-in link to the Chatwoot frame without a session', async () => {
    const consoleEnv = {
      ...env(),
      ASSETS: assets,
      CONSOLE_SIGNIN: 'on',
      KEYCLOAK_ISSUER: 'https://identity.example/realms/forge',
      KEYCLOAK_CLIENT_SECRET: 'fixture',
      CHATWOOT_BRIDGE_URL: 'https://app.chatwoot.com',
    }
    const page = (path: string, dest: string, deployment = consoleEnv) =>
      worker.fetch(
        new Request(`https://console.example${path}`, {
          headers: { accept: 'text/html', 'sec-fetch-dest': dest },
        }),
        deployment
      )
    const frame = await page('/desk-panel', 'iframe')
    expect(frame.status).toBe(200)
    expect(frame.headers.get('set-cookie')).toBeNull()
    expect(frame.headers.get('cache-control')).toBe('no-store')
    expect(frame.headers.get('content-security-policy')).toContain(
      'frame-ancestors https://app.chatwoot.com'
    )
    expect(await frame.text()).toContain(
      'href="/staff/tickets" target="_blank" rel="noopener noreferrer"'
    )
    for (const response of [
      await page('/desk-panel', 'document'),
      await page('/desk-panel', 'iframe', {
        ...consoleEnv,
        CHATWOOT_BRIDGE_URL: '',
      }),
      await page('/staff/tickets', 'iframe'),
    ]) {
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toMatch(/^\/auth\/sign-in\?/)
    }
  })

  it('gives a customer the chat widget, and staff only the desk address', async () => {
    const desk = {
      CHATWOOT_URL: 'https://support.arcforge.au',
      CHATWOOT_WEBSITE_TOKEN: 'Hm6bkWekS5UQqSgMVVcUdjxW',
      CHATWOOT_IDENTITY_KEY: 'k',
      STAFF_ACCOUNT_ID: installation.staffAccount,
    }
    const me = async (orgs: string[]) =>
      (await (
        await handleApi(
          get('/api/me'),
          { ...env(), ...desk },
          {
            verify: signedIn,
            directory: {
              accountsOf: async () =>
                orgs.map((id) => ({ id, name: id, role: 'member' })),
              roleOf: async () => 'member',
              inGroup: async () => false,
            } as unknown as AccountsDirectory,
          }
        )
      ).json()) as Record<string, unknown>
    const customer = await me(['c7k2mq'])
    expect(customer.supportDesk).toBe('https://support.arcforge.au')
    expect(customer.supportChat).toMatchObject({
      url: 'https://support.arcforge.au',
      websiteToken: 'Hm6bkWekS5UQqSgMVVcUdjxW',
      identifier: UID,
    })
    const staff = await me([installation.staffAccount])
    expect(staff.supportDesk).toBe('https://support.arcforge.au')
    expect(staff.supportChat).toBe(null)
  })

  it('sends pages with headers that stop framing, outside scripts and referrers', async () => {
    const h = await page()
    expect(h.get('content-security-policy')).toContain("script-src 'self'")
    expect(h.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(h.get('x-frame-options')).toBe('DENY')
    expect(h.get('referrer-policy')).toBe('no-referrer')
    expect(h.get('x-content-type-options')).toBe('nosniff')
  })
})

describe('embedded checkout document CSP', () => {
  it('uses one exact-origin policy across root, account, order reload and SPA entry documents', async () => {
    const asset = {
      fetch: async () =>
        new Response('<html>fixture</html>', {
          headers: { 'content-type': 'text/html' },
        }),
    } as unknown as Fetcher
    const policies = new Set<string>()
    for (const path of [
      '/',
      '/create-agent',
      '/purchase/order',
      '/accounts/c7k2mq/buy',
    ]) {
      const res = await worker.fetch(get(path), { ...env(), ASSETS: asset })
      const csp = res.headers.get('content-security-policy')!
      policies.add(csp)
      expect(csp).toContain('https://js.stripe.com')
      expect(csp).toContain('https://checkout.stripe.com')
      expect(csp).toContain("frame-ancestors 'none'")
      expect(csp).not.toContain('*')
      expect(csp).not.toContain('unsafe-eval')
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
    expect(policies.size).toBe(1)
    const publicBuy = await worker.fetch(get('/buy'), {
      ...env(),
      ASSETS: asset,
    })
    const csp = publicBuy.headers.get('content-security-policy')!
    expect(csp).toContain('https://challenges.cloudflare.com')
    expect(csp.match(/(?:^|; )frame-src /g)).toHaveLength(1)
    expect(csp.match(/(?:^|; )connect-src /g)).toHaveLength(1)
    expect(csp).toContain('https://js.stripe.com')
  })
  it('rejects cross-site, non-JSON and oversized session writes before authentication or provider access', async () => {
    const base = { ...env(), CONSOLE_ORIGIN: 'https://console.example' }
    for (const [headers, status] of [
      [
        { origin: 'https://evil.example', 'content-type': 'application/json' },
        403,
      ],
      [
        { origin: 'https://console.example', 'content-type': 'text/plain' },
        415,
      ],
      [
        {
          origin: 'https://console.example',
          'content-type': 'application/json',
          'content-length': '9000',
        },
        413,
      ],
    ] as const) {
      const request = new Request(
        'https://console.example/api/orders/0b0e7d3c-1111-4222-8333-444455556666/session',
        { method: 'POST', headers, body: '{}' }
      )
      const res = await handleApi(request, base, {
        verify: async () => {
          throw new Error('must not authenticate rejected write')
        },
      })
      expect(res.status).toBe(status)
    }
  })
})
