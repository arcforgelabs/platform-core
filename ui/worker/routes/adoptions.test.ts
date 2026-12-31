import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutsideSubscription } from '../checkout'
import { handleApi, type Env } from '../index'
import { installation } from '../installation'
import type { AccountsDirectory, Role } from '../keycloak'
import { claimAdoptedOrders } from './adoptions'

// The adoption route against an in-memory table, a stub directory and a
// stub Stripe read. Only a staff admin (an Owner of the staff account),
// after the step-up, may adopt; one
// subscription gives one order; the order has no buyer until the invited
// Owner visits.
let sub: OutsideSubscription
vi.mock('../checkout', async (original) => ({
  ...(await original<typeof import('../checkout')>()),
  readSubscription: async () => sub,
}))

const STAFF = installation.staffAccount
const ME = '154503e8-c46d-48e2-80f3-a6e05ee4278b'
const ORIGIN = 'https://console.example'
const OWNER = '22222222-2222-4222-8222-222222222222'
const BODY = {
  subscription_id: 'sub_1Abcdefghij',
  email: 'Owner@Acme.example',
  account_name: 'Acme',
  agent_name: 'Reef',
  sku: 'team',
}

function table() {
  const writes: { sql: string; args: unknown[] }[] = []
  const taken = new Set<string>()
  const statement = (sql: string) => {
    let args: unknown[] = []
    const s = {
      bind(...values: unknown[]) {
        args = values
        return s
      },
      async first() {
        return taken.has(args[0] as string) ? { order_id: 'o' } : null
      },
      async all() {
        return { results: [] }
      },
      async run() {
        writes.push({ sql, args })
        return {}
      },
      get sql() {
        return sql
      },
      get args() {
        return args
      },
    }
    return s
  }
  const db = {
    prepare: statement,
    async batch(list: { sql: string; args: unknown[] }[]) {
      for (const s of list) writes.push({ sql: s.sql, args: s.args })
      return []
    },
  }
  return { db: db as unknown as D1Database, writes, taken }
}

async function post(
  role: Role | null,
  body: unknown,
  t = table(),
  opts: { amr?: string[]; path?: string; support?: boolean } = {}
) {
  const made: unknown[][] = []
  const dir = {
    roleOf: async (account: string) => (account === STAFF ? role : null),
    inGroup: async (account: string, _uid: string, path: string) =>
      account === STAFF && path === 'staff/support' && !!opts.support,
    members: async (account: string) =>
      account === 'c9x8w7'
        ? [{ uid: OWNER, email: 'o@x.example', name: 'o', role: 'owner' }]
        : [],
    createAccountFor: async (email: string, name: string) => {
      made.push([email, name])
      return { id: 'c7k2mq', name }
    },
  } as unknown as AccountsDirectory
  const env: Env = {
    ASSETS: {} as Fetcher,
    CLAWS: {} as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    STEP_UP_AUD: 'step-aud',
    CONSOLE_ORIGIN: ORIGIN,
    STAFF_ACCOUNT_ID: STAFF,
    CHECKOUT_DB: t.db,
  }
  const res = await handleApi(
    new Request(`${ORIGIN}${opts.path ?? '/api/staff/high/adoptions'}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
    {
      verify: async () => ({
        email: 'me@x.example',
        name: 'me',
        uid: ME,
        orgs: [],
        amr: opts.amr ?? ['pwd', 'hwk'],
        authTime: Math.floor(Date.now() / 1000),
      }),
      directory: dir,
    }
  )
  return {
    status: res.status,
    body: (await res.json()) as { order_id?: string; stripe?: unknown },
    made,
    ...t,
  }
}

beforeEach(() => {
  sub = {
    id: 'sub_1Abcdefghij',
    livemode: true,
    active: true,
    paid: true,
    priceId: 'price_hand',
    quantity: 1,
    items: 1,
    orderId: null,
  }
})

describe('staff adoptions', () => {
  it('lets only a staff admin adopt, after the step-up', async () => {
    for (const [role, status, support] of [
      [null, 404, false],
      ['member', 404, false],
      ['admin', 404, false],
      ['member', 403, true],
    ] as const) {
      const r = await post(role, BODY, table(), { support })
      expect(r.status).toBe(status)
      expect(r.made).toEqual([])
      expect(r.writes).toEqual([])
    }
    // An Owner whose step-up sign-in used no security key.
    const noKey = await post('owner', BODY, table(), { amr: ['pwd', 'otp'] })
    expect(noKey.status).toBe(403)
    expect(noKey.body).toEqual({ error: 'step-up needed' })
    expect(noKey.writes).toEqual([])
    // The plain path never adopts, whatever the sign-in.
    const plain = await post('owner', BODY, table(), {
      path: '/api/staff/adoptions',
    })
    expect(plain.status).toBe(405)
    expect(plain.made).toEqual([])
  })

  it('makes an invited account and an order with no buyer yet', async () => {
    const r = await post('owner', BODY)
    expect(r.status).toBe(201)
    expect(r.made).toEqual([['owner@acme.example', 'Acme']])
    const order = r.writes.find((w) =>
      w.sql.startsWith('INSERT INTO checkout_orders')
    )!
    // id, hash, sku, price, created, origin, account, agent, name, paid_at
    expect(order.args[2]).toBe('team')
    expect(order.args[3]).toBe('price_hand')
    expect(order.args[5]).toBe('staff-adoption')
    expect(order.args[6]).toBe('c7k2mq')
    expect(order.args[7]).toBe(null)
    const link = r.writes.find((w) =>
      w.sql.startsWith('INSERT INTO stripe_events')
    )!
    expect(link.args).toEqual([
      'adopt_' + r.body.order_id,
      r.body.order_id,
      'sub_1Abcdefghij',
      expect.any(Number),
    ])
    expect(r.body.stripe).toEqual({
      subscription: {
        id: 'sub_1Abcdefghij',
        metadata: { order_id: r.body.order_id },
      },
      price: { id: 'price_hand', metadata: { sku: 'team' } },
    })
    expect(
      r.writes.some((w) => w.sql.startsWith('INSERT INTO account_audit'))
    ).toBe(true)
  })

  it('refuses a subscription that is not active or already has an order', async () => {
    sub.active = false
    expect((await post('owner', BODY)).status).toBe(409)
    sub.active = true
    sub.orderId = '11111111-1111-1111-1111-111111111111'
    expect((await post('owner', BODY)).status).toBe(409)
    sub.orderId = null
    const t = table()
    t.taken.add('sub_1Abcdefghij')
    const r = await post('owner', BODY, t)
    expect(r.status).toBe(409)
    expect(r.made).toEqual([])
  })

  it('builds for an existing account with its Owner as the buyer', async () => {
    const { email: _e, account_name: _n, ...rest } = BODY
    void _e
    void _n
    const r = await post('owner', { ...rest, account_id: 'c9x8w7' })
    expect(r.status).toBe(201)
    expect(r.made).toEqual([])
    const order = r.writes.find((w) =>
      w.sql.startsWith('INSERT INTO checkout_orders')
    )!
    expect(order.args[6]).toBe('c9x8w7')
    expect(order.args[7]).toBe(OWNER)
    // An account with no Owner cannot take an order.
    expect(
      (await post('owner', { ...rest, account_id: 'c7k2mq' })).status
    ).toBe(409)
    // Not both forms at once.
    expect(
      (await post('owner', { ...BODY, account_id: 'c9x8w7' })).status
    ).toBe(400)
  })

  it('refuses unknown fields and a bad agent name', async () => {
    expect((await post('owner', { ...BODY, price: 'x' })).status).toBe(400)
    expect((await post('owner', { ...BODY, agent_name: '<b>' })).status).toBe(
      400
    )
  })
})

describe('claimAdoptedOrders', () => {
  function open(rows: { order_id: string; box_id: string | null }[]) {
    const t = table()
    const prepare = t.db.prepare.bind(t.db)
    const asked: unknown[][] = []
    ;(t.db as unknown as { prepare: unknown }).prepare = (sql: string) => {
      const s = prepare(sql)
      if (!sql.startsWith('SELECT')) return s
      return {
        bind: (...args: unknown[]) => {
          asked.push(args)
          return { all: async () => ({ results: rows }) }
        },
      }
    }
    return { t, asked }
  }

  it('names an Owner as the buyer of their adopted orders only', async () => {
    const { t, asked } = open([{ order_id: 'o1', box_id: null }])
    await claimAdoptedOrders(t.db, ME, [
      { id: 'c7k2mq', role: 'owner' },
      { id: 'c9x8w7', role: 'member' },
    ])
    expect(asked).toEqual([['c7k2mq', 'staff-adoption']])
    expect(t.writes.map((w) => w.args)).toEqual([
      [ME, 'c7k2mq', 'staff-adoption'],
    ])
  })

  it('makes the new Owner administer a box that was built before they joined', async () => {
    const { t } = open([
      { order_id: 'o1', box_id: 'b4k9tx' },
      { order_id: 'o2', box_id: null },
    ])
    const set: unknown[][] = []
    const dir = {
      setBoxUser: async (...args: unknown[]) => {
        set.push(args)
      },
    }
    await claimAdoptedOrders(t.db, ME, [{ id: 'c7k2mq', role: 'owner' }], dir)
    expect(set).toEqual([['c7k2mq', 'b4k9tx', ME, 'administer']])
    expect(t.writes).toHaveLength(1)
  })

  it('keeps the order unclaimed when Keycloak fails, so the next visit tries again', async () => {
    const { t } = open([{ order_id: 'o1', box_id: 'b4k9tx' }])
    const dir = {
      setBoxUser: async () => {
        throw new Error('keycloak down')
      },
    }
    await claimAdoptedOrders(t.db, ME, [{ id: 'c7k2mq', role: 'owner' }], dir)
    expect(t.writes).toHaveLength(0)
  })

  it('writes nothing with no open adopted order', async () => {
    const { t } = open([])
    await claimAdoptedOrders(t.db, ME, [{ id: 'c7k2mq', role: 'owner' }])
    expect(t.writes).toHaveLength(0)
  })
})
