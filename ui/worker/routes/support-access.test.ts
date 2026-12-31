import { beforeEach, describe, expect, it } from 'vitest'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory, Role } from '../keycloak'

// Customer-set staff support access (docs/support-access.md, step 2).
const OWNER = '11111111-1111-4111-8111-111111111111'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const USER = '33333333-3333-4333-8333-333333333333'
const ORIGIN = 'https://console.example'
const HOUR = 3600 * 1000

const roles: Record<string, Role> = {
  [OWNER]: 'owner',
  [ADMIN]: 'admin',
  [USER]: 'member',
}
// Grant lines by store key: "account" or the box id.
let store: Record<string, string[]>
let audit: unknown[][]

beforeEach(() => {
  store = {}
  audit = []
})

const claws = JSON.stringify([
  { name: 'b4x9tz', hostname: 'b4x9tz.example', account: 'cqrs00' },
  { name: 'b7k2mn', hostname: 'b7k2mn.example', account: 'cqrs00' },
  { name: 'b9zzzz', hostname: 'b9zzzz.example', account: 'cother' },
])

async function call(uid: string, method: string, path: string, body?: unknown) {
  const dir = {
    roleOf: async (account: string, who: string) =>
      account === 'cqrs00' ? (roles[who] ?? null) : null,
    // The Admin is on box b7k2mn's no-access list.
    inGroup: async (_a: string, who: string, path: string) =>
      who === ADMIN && path === 'boxes/b7k2mn/blocked',
    supportGrants: async (_a: string, box: string | null) =>
      store[box ?? 'account'] ?? [],
    setSupportGrants: async (_a: string, box: string | null, v: string[]) => {
      store[box ?? 'account'] = v
    },
  } as unknown as AccountsDirectory
  const db = {
    prepare: () => {
      const s = {
        bind: (...v: unknown[]) => (audit.push(v), s),
        run: async () => ({}),
      }
      return s
    },
  } as unknown as D1Database
  const env: Env = {
    ASSETS: {} as Fetcher,
    CLAWS: { get: async () => claws } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: ORIGIN,
    CHECKOUT_DB: db,
  }
  const res = await handleApi(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    {
      verify: async () => ({ email: 'x@y.example', name: 'x', uid, orgs: [] }),
      directory: dir,
    }
  )
  return { status: res.status, body: (await res.json()) as Body }
}

type Grant = { level: string; source: string; by: string }
type Body = {
  grant?: Grant
  grants?: Grant[]
  invalid?: number
  levels?: string[]
  boxes?: string[]
}

const BOX = '/api/claws/b4x9tz/support/access'
const ACCOUNT = '/api/accounts/cqrs00/support/access'
const SWITCH = '/api/accounts/cqrs00/support/access/boxes'
const soon = () => new Date(Date.now() + 2 * HOUR).toISOString()

describe('box support access', () => {
  it('lets an Admin grant box.user until a date, and lists it', async () => {
    const put = await call(ADMIN, 'PUT', BOX, {
      level: 'box.user',
      until: soon(),
      reason: 'See the broken chat',
    })
    expect(put.status).toBe(200)
    expect(put.body.grant).toMatchObject({
      level: 'box.user',
      source: 'customer',
      by: ADMIN,
    })
    expect(store.b4x9tz).toHaveLength(1)
    expect(audit.at(-1)).toEqual([
      'cqrs00',
      ADMIN,
      'support.access.grant',
      'b4x9tz/box.user',
      expect.any(Number),
    ])
    const get = await call(OWNER, 'GET', BOX)
    expect(get.body.grants).toHaveLength(1)
    expect(get.body.levels).toEqual(['box.user', 'box.admin'])
  })

  it('replaces the line for the same level, and ends it', async () => {
    await call(OWNER, 'PUT', BOX, {
      level: 'box.admin',
      until: soon(),
      reason: 'a',
    })
    await call(OWNER, 'PUT', BOX, {
      level: 'box.admin',
      until: null,
      reason: 'b',
    })
    expect(store.b4x9tz).toHaveLength(1)
    expect(store.b4x9tz[0]).toContain('|standing||')
    const del = await call(OWNER, 'DELETE', `${BOX}?level=box.admin`)
    expect(del.status).toBe(200)
    expect(store.b4x9tz).toEqual([])
  })

  it('refuses the deep lane, a long grant and a missing reason', async () => {
    for (const body of [
      { level: 'box.shell', until: soon(), reason: 'x' },
      { level: 'box.root', until: soon(), reason: 'x' },
      {
        level: 'box.user',
        until: new Date(Date.now() + 8 * 24 * HOUR).toISOString(),
        reason: 'x',
      },
      { level: 'box.user', until: soon(), reason: ' ' },
      { level: 'box.user', until: soon(), reason: 'x', extra: 1 },
    ])
      expect((await call(OWNER, 'PUT', BOX, body)).status).toBe(400)
    expect(store.b4x9tz).toBeUndefined()
  })

  it('hides the box from a User and a blocked Admin', async () => {
    expect((await call(USER, 'GET', BOX)).status).toBe(403)
    expect(
      (await call(ADMIN, 'GET', '/api/claws/b7k2mn/support/access')).status
    ).toBe(404)
    expect(
      (await call(OWNER, 'GET', '/api/claws/b9zzzz/support/access')).status
    ).toBe(404)
  })

  it('shows a bad stored line as invalid, and drops it on write', async () => {
    store.b4x9tz = ['1|box.root|self||x|y|z']
    expect((await call(OWNER, 'GET', BOX)).body).toMatchObject({
      grants: [],
      invalid: 1,
    })
    await call(OWNER, 'PUT', BOX, {
      level: 'box.user',
      until: soon(),
      reason: 'a',
    })
    expect(store.b4x9tz).toHaveLength(1)
    expect(store.b4x9tz[0]).toMatch(/^1\|box\.user\|customer\|/)
  })
})

describe('a change that loses a race', () => {
  it('writes again until an end holds, then gives up with 409', async () => {
    const line = (lvl: string) =>
      `1|${lvl}|standing||${new Date().toISOString()}|${OWNER}|x`
    store.b4x9tz = [line('box.admin')]
    // A racing write puts the ended line back once, right after our write.
    let races = 1
    store = new Proxy(store, {
      get(t, k) {
        if (k === 'b4x9tz' && races > 0 && t.b4x9tz?.length === 0) {
          races--
          t.b4x9tz = [line('box.admin')]
        }
        return Reflect.get(t, k)
      },
    })
    const res = await call(OWNER, 'DELETE', `${BOX}?level=box.admin`)
    expect(res.status).toBe(200)
    expect(store.b4x9tz).toEqual([])
    races = 99
    store.b4x9tz = [line('box.admin')]
    expect((await call(OWNER, 'DELETE', `${BOX}?level=box.admin`)).status).toBe(
      409
    )
  })

  it('takes an end time without milliseconds', async () => {
    const until = new Date(Date.now() + 2 * HOUR)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z')
    const res = await call(OWNER, 'PUT', BOX, {
      level: 'box.user',
      until,
      reason: 'x',
    })
    expect(res.status).toBe(200)
  })
})

describe('account support access', () => {
  it('is Owner only', async () => {
    expect((await call(ADMIN, 'GET', ACCOUNT)).status).toBe(403)
    expect((await call(USER, 'GET', ACCOUNT)).status).toBe(403)
  })

  it('gives timed Owner mirror, but never standing Owner mirror', async () => {
    const ok = await call(OWNER, 'PUT', ACCOUNT, {
      level: 'account.owner',
      until: soon(),
      reason: 'Fix the billing page',
    })
    expect(ok.status).toBe(200)
    expect(store.account).toHaveLength(1)
    const standing = await call(OWNER, 'PUT', ACCOUNT, {
      level: 'account.owner',
      until: null,
      reason: 'x',
    })
    expect(standing.status).toBe(400)
    expect(
      (
        await call(OWNER, 'PUT', ACCOUNT, {
          level: 'console.view',
          until: null,
          reason: 'Read-only help',
        })
      ).status
    ).toBe(200)
    expect(store.account).toHaveLength(2)
  })

  it('refuses box levels at account scope', async () => {
    const res = await call(OWNER, 'PUT', ACCOUNT, {
      level: 'box.user',
      until: soon(),
      reason: 'x',
    })
    expect(res.status).toBe(400)
  })
})

describe('the big standing switch', () => {
  it('turns standing on for every box of the account, then off', async () => {
    store.b4x9tz = []
    await call(OWNER, 'PUT', BOX, {
      level: 'box.admin',
      until: soon(),
      reason: 't',
    })
    const on = await call(OWNER, 'PUT', SWITCH, {
      on: true,
      level: 'box.user',
      reason: 'Help with set-up',
    })
    expect(on.status).toBe(200)
    expect(on.body.boxes).toEqual(['b4x9tz', 'b7k2mn'])
    expect(store.b7k2mn).toHaveLength(1)
    expect(store.b4x9tz).toHaveLength(2)
    expect(store.b9zzzz).toBeUndefined()
    const off = await call(OWNER, 'PUT', SWITCH, { on: false })
    expect(off.status).toBe(200)
    expect(store.b7k2mn).toEqual([])
    // The timed grant stays to its end.
    expect(store.b4x9tz).toHaveLength(1)
    expect(store.b4x9tz[0]).toContain('|customer|')
    expect(audit.at(-1)?.slice(2, 4)).toEqual([
      'support.access.all-off',
      'b7k2mn',
    ])
  })

  it('is Owner only', async () => {
    expect((await call(ADMIN, 'PUT', SWITCH, { on: false })).status).toBe(403)
  })
})
