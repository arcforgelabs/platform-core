import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Identity } from '../access'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory, Role } from '../keycloak'
import { handleRunner } from '../runner'

const OWNER = '11111111-1111-4111-8111-111111111111'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const ORIGIN = 'https://platform.example'
const ORDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SIZES = [
  {
    sku: 'team-plus',
    label: 'Team Plus',
    price_aud_month: 586.36,
    grows_from: ['team'],
  },
  {
    sku: 'team-max',
    label: 'Team Max',
    price_aud_month: 680.91,
    grows_from: ['team', 'team-plus'],
  },
]

const records = [
  {
    name: 'cqrs00',
    account: 'cqrs00',
    label: 'Quarry',
    hostname: 'cqrs00.arcforge.space',
  },
  {
    name: 'bhand0',
    account: 'cqrs00',
    label: 'By hand',
    hostname: 'bhand0.arcforge.space',
  },
]

let mf: Miniflare
let db: D1Database

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'resizes-d1',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { CHECKOUT_DB: 'resizes' },
        },
      ],
    })
  )
  db = (await mf.getD1Database(
    'CHECKOUT_DB',
    'resizes-d1'
  )) as unknown as D1Database
  for (const file of [
    '0001_checkout.sql',
    '0002_order_account.sql',
    '0008_embedded_checkout.sql',
    '0003_account_audit.sql',
    '0005_order_runner.sql',
    '0024_box_removals.sql',
    '0025_box_resizes.sql',
  ]) {
    const sql = readFileSync(`worker/migrations/${file}`, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    await db.batch(
      sql
        .split(/;(?!\s*END;)/)
        .filter((s) => s.trim())
        .map((s) => db.prepare(s))
    )
  }
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})
beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM account_audit'),
    db.prepare('DELETE FROM box_resizes'),
    db.prepare('DELETE FROM box_removals'),
    db.prepare('DELETE FROM runner_orders'),
    db.prepare('DELETE FROM stripe_events'),
    db.prepare('DELETE FROM checkout_orders'),
    db.prepare(
      `INSERT INTO checkout_orders (id, capability_hash, sku, price_id, created_at, origin, session_id, account_id, created_by, agent_name, paid_at)
       VALUES ('${ORDER}', 'h', 'team', 'price_1', 1, 'console', 'cs_1', 'cqrs00', '${OWNER}', 'Quarry', 2)`
    ),
    db.prepare(
      `INSERT INTO stripe_events (event_id, order_id, subscription_id, received_at) VALUES ('evt_1', '${ORDER}', 'sub_12345678', 3)`
    ),
    db.prepare(
      `INSERT INTO runner_orders (order_id, state, stage, box_id, updated_at) VALUES ('${ORDER}', 'built', 9, 'cqrs00', 4)`
    ),
  ])
})

const roles: Record<string, Role> = { [OWNER]: 'owner', [ADMIN]: 'admin' }
const dir = {
  roleOf: async (account: string, uid: string) =>
    account === 'cqrs00' ? (roles[uid] ?? null) : null,
  inGroup: async () => false,
  accountsOf: async (uid: string) =>
    roles[uid] ? [{ id: 'cqrs00', name: 'Quarry', role: roles[uid] }] : [],
} as unknown as AccountsDirectory

const env = (over: Partial<Env> = {}): Env =>
  ({
    ASSETS: {} as Fetcher,
    CLAWS: {
      get: async () => JSON.stringify(records),
    } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    STEP_UP_AUD: 'step-up-aud',
    BOX_SIZES: JSON.stringify(SIZES),
    CONSOLE_ORIGIN: ORIGIN,
    CHECKOUT_DB: db,
    RUNNER_ACCESS_AUD: 'runner-aud',
    RUNNER_CLIENT_ID: 'runner.access',
    ...over,
  }) as unknown as Env

const person = (uid: string, authAgo = 60): Identity => ({
  email: 'x@quarry.example',
  name: 'x',
  uid,
  orgs: ['cqrs00'],
  authTime: Math.floor(Date.now() / 1000) - authAgo,
})

const call = (method: string, path: string, who: Identity, body?: unknown) => {
  const text = body === undefined ? undefined : JSON.stringify(body)
  return handleApi(
    new Request(`${ORIGIN}${path}`, {
      method,
      body: text,
      headers: text
        ? {
            origin: ORIGIN,
            'content-type': 'application/json',
            'content-length': String(text.length),
          }
        : {},
    }),
    env(),
    {
      verify: async () => ({ ...who }),
      directory: dir,
    }
  )
}
const grow = (who: Identity, sku: unknown = 'team-plus', box = 'cqrs00') =>
  call('POST', `/api/claws/${box}/resize`, who, { sku })
const look = async (who: Identity, box = 'cqrs00') =>
  (await call('GET', `/api/claws/${box}/resize`, who)).json()

const rows = async () =>
  (
    await db
      .prepare(
        'SELECT box_id, order_id, from_sku, to_sku, state, requested_by FROM box_resizes'
      )
      .all()
  ).results

describe('GET /api/claws/:box/resize', () => {
  it('shows the box size and the bigger sizes on sale', async () => {
    expect(await look(person(ADMIN))).toEqual({
      sku: 'team',
      sizes: [
        { sku: 'team-plus', label: 'Team Plus', price_aud_month: 586.36 },
        { sku: 'team-max', label: 'Team Max', price_aud_month: 680.91 },
      ],
      resize: null,
    })
  })

  it('answers 404 while no size is on sale', async () => {
    const res = await handleApi(
      new Request(`${ORIGIN}/api/claws/cqrs00/resize`),
      env({ BOX_SIZES: undefined }),
      { verify: async () => person(OWNER), directory: dir }
    )
    expect(res.status).toBe(404)
  })
})

describe('POST /api/claws/:box/resize', () => {
  it('records an Owner resize of a paid box', async () => {
    const res = await grow(person(OWNER))
    expect(res.status).toBe(202)
    expect(await res.json()).toMatchObject({
      resize: { to_sku: 'team-plus', state: 'requested', stage: 0 },
    })
    expect(await rows()).toEqual([
      {
        box_id: 'cqrs00',
        order_id: ORDER,
        from_sku: 'team',
        to_sku: 'team-plus',
        state: 'requested',
        requested_by: OWNER,
      },
    ])
    const logged = await db
      .prepare('SELECT action, target FROM account_audit')
      .all()
    expect(logged.results).toEqual([{ action: 'box.resize', target: 'cqrs00' }])
  })

  it('refuses an Admin: only the Owner changes the bill', async () => {
    expect((await grow(person(ADMIN))).status).toBe(403)
    expect(await rows()).toEqual([])
  })

  it('refuses a size that is not a bigger size on sale', async () => {
    for (const sku of ['team', 'personal', 'team-huge', null]) {
      expect((await grow(person(OWNER), sku)).status).toBe(400)
    }
    expect(await rows()).toEqual([])
  })

  it('refuses a box that no paid order built', async () => {
    expect((await grow(person(OWNER), 'team-plus', 'bhand0')).status).toBe(409)
  })

  it('takes one open resize, then grows from the new size', async () => {
    expect((await grow(person(OWNER))).status).toBe(202)
    expect((await grow(person(OWNER), 'team-max')).status).toBe(409)
    await db.prepare(`UPDATE box_resizes SET state = 'resized'`).run()
    const after = (await look(person(OWNER))) as {
      sku: string
      sizes: unknown[]
    }
    expect(after.sku).toBe('team-plus')
    expect(after.sizes).toEqual([
      { sku: 'team-max', label: 'Team Max', price_aud_month: 680.91 },
    ])
    expect((await grow(person(OWNER), 'team-max')).status).toBe(202)
    expect((await grow(person(OWNER), 'team-max')).status).toBe(409)
  })

  it('refuses a box being deleted', async () => {
    await db
      .prepare(
        `INSERT INTO box_removals (id, account_id, box_id, order_id, requested_by, requested_at, updated_at)
         VALUES ('r1', 'cqrs00', 'cqrs00', '${ORDER}', '${OWNER}', 1, 1)`
      )
      .run()
    expect((await grow(person(OWNER))).status).toBe(409)
  })
})

describe('runner resizes API', () => {
  const runner = (method: string, path: string, body?: unknown) => {
    const text = body === undefined ? undefined : JSON.stringify(body)
    return handleRunner(
      new Request(`${ORIGIN}${path}`, {
        method,
        body: text,
        headers: text
          ? {
              'content-type': 'application/json',
              'content-length': String(text.length),
            }
          : {},
      }),
      env(),
      { verify: async () => undefined as never }
    )
  }

  it('lists the asks with their subscription and records each move', async () => {
    await grow(person(OWNER))
    const list = (await (
      await runner('GET', '/api/runner/resizes')
    ).json()) as {
      resizes: { resize_id: string }[]
    }
    expect(list.resizes).toMatchObject([
      {
        account_id: 'cqrs00',
        box_id: 'cqrs00',
        order_id: ORDER,
        from_sku: 'team',
        to_sku: 'team-plus',
        subscription_id: 'sub_12345678',
        requested_by: OWNER,
        state: 'requested',
      },
    ])
    const id = list.resizes[0].resize_id
    const post = (state: string, stage = 1) =>
      runner('POST', `/api/runner/resizes/${id}`, { state, stage })
    expect((await post('resizing')).status).toBe(200)
    expect((await post('resized', 6)).status).toBe(200)
    expect((await post('resizing')).status).toBe(409)
    expect(
      (
        (await (await runner('GET', '/api/runner/resizes')).json()) as {
          resizes: unknown[]
        }
      ).resizes
    ).toEqual([])
  })
})
