import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import type Stripe from 'stripe'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { computerBillingRoute } from '../billing/computers'
import type { LegacyReader } from '../billing/reconcile'
import { consoleData } from '../data'
import type { AccountsDirectory, Role } from '../keycloak'
import {
  billingRoute,
  portalFrom,
  shadowRoute,
  type PortalPort,
} from './billing'
import type { RouteContext } from './context'
import { handleSpend } from './spend'

// The portal route against a real D1 and a fake Stripe port. Only an Owner
// opens the portal, and only for a paid box of their own account.
const ACCOUNT = 'c7k2mq'
const ORIGIN = 'https://console.example'
let mf: Miniflare
let db: D1Database
let opened: string[] = []
let customers: Record<string, string | null> = {}
let portalUrl = 'https://billing.stripe.com/p/session/synthetic'

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'billing',
          modules: true,
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { DB: 'billing' },
        },
      ],
    })
  )
  db = (await mf.getD1Database('DB', 'billing')) as unknown as D1Database
  for (const file of [
    '0001_checkout.sql',
    '0002_order_account.sql',
    '0003_account_audit.sql',
    '0004_credit_topups.sql',
    '0006_credit_usage.sql',
  ]) {
    const sql = readFileSync(`worker/migrations/${file}`, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    await db.batch(
      sql
        .split(';')
        .filter((s) => s.trim())
        .map((s) => db.prepare(s))
    )
  }
  await db
    .prepare('ALTER TABLE checkout_orders ADD COLUMN request_livemode INTEGER')
    .run()
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})
beforeEach(async () => {
  opened = []
  customers = { cs_a: 'cus_a', cs_b: 'cus_b', cs_other: 'cus_other' }
  portalUrl = 'https://billing.stripe.com/p/session/synthetic'
  await db.batch([
    db.prepare('DELETE FROM checkout_orders'),
    db.prepare('DELETE FROM account_audit'),
  ])
})

async function order(
  id: string,
  session: string,
  account = ACCOUNT,
  paid = true,
  sandbox = false
) {
  await db
    .prepare(
      "INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin, account_id, agent_name, session_id, paid_at, request_livemode) VALUES (?, 'h', 'team-server', 'price_x', 1, ?, ?, 'Helper', ?, ?, ?)"
    )
    .bind(
      id,
      sandbox ? 'sandbox-order' : 'x',
      account,
      session,
      paid ? Date.now() : null,
      sandbox ? 0 : null
    )
    .run()
}

const port: PortalPort = {
  customerOf: async (s) => customers[s] ?? null,
  open: async (customer, returnUrl) => {
    opened.push(customer + ' ' + returnUrl)
    return portalUrl
  },
}

async function call(
  role: Role | null,
  body: unknown = {},
  path = ACCOUNT,
  method = 'POST'
) {
  const ctx = {
    url: new URL(`${ORIGIN}/api/accounts/${path}/billing/portal`),
    identity: { email: 'me@x.example', name: 'me', uid: 'u-1', orgs: [] },
    dir: {
      roleOf: async () => role,
    } as unknown as AccountsDirectory,
    data: consoleData({ CHECKOUT_DB: db }),
    checkout: { CHECKOUT_ORIGIN: ORIGIN },
  } as unknown as RouteContext
  const res = await billingRoute(() => port)(
    new Request(ctx.url, {
      method,
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    }),
    ctx
  ).catch((e: { status: number; message: string }) =>
    Response.json({ error: e.message }, { status: e.status })
  )
  return {
    status: res!.status,
    body: (await res!.json()) as Record<string, unknown>,
  }
}

describe('billing portal', () => {
  it('opens the portal for the Owner of a one-box account, with an audit row', async () => {
    await order('o-a', 'cs_a')
    await order('o-test', 'cs_test', ACCOUNT, true, true)
    const res = await call('owner')
    expect(res).toEqual({ status: 200, body: { url: portalUrl } })
    expect(opened).toEqual(['cus_a https://console.example/billing'])
    expect(
      await db.prepare('SELECT action, target FROM account_audit').first()
    ).toEqual({ action: 'billing.portal', target: 'o-a' })
  })

  it('refuses an Admin, a Member and an outsider before Stripe', async () => {
    await order('o-a', 'cs_a')
    for (const role of ['admin', 'member', null] as const)
      expect((await call(role)).status).toBeGreaterThanOrEqual(403)
    expect(opened).toEqual([])
  })

  it('asks the Owner to pick a box when there are two, and opens the one picked', async () => {
    await order('o-a', 'cs_a')
    await order('o-b', 'cs_b')
    const pick = await call('owner')
    expect(pick.status).toBe(409)
    expect(pick.body.boxes).toEqual([
      { order_id: 'o-a', sku: 'team-server', name: 'Helper' },
      { order_id: 'o-b', sku: 'team-server', name: 'Helper' },
    ])
    expect((await call('owner', { order_id: 'o-b' })).status).toBe(200)
    expect(opened).toEqual(['cus_b https://console.example/billing'])
  })

  it('never opens another account or an unpaid box', async () => {
    await order('o-other', 'cs_other', 'c9zzzz')
    await order('o-unpaid', 'cs_a', ACCOUNT, false)
    expect((await call('owner')).status).toBe(404)
    expect((await call('owner', { order_id: 'o-other' })).status).toBe(404)
    expect(opened).toEqual([])
  })

  it('refuses other input, a wrong-mode session and a foreign portal address', async () => {
    await order('o-a', 'cs_a')
    expect((await call('owner', { customer: 'cus_evil' })).status).toBe(400)
    expect((await call('owner', {}, ACCOUNT, 'GET')).status).toBe(405)
    customers.cs_a = null
    expect((await call('owner')).status).toBe(503)
    customers.cs_a = 'cus_a'
    portalUrl = 'https://evil.example/p'
    expect((await call('owner')).status).toBe(503)
  })

  it('stays closed until the key and the portal configuration are placed', () => {
    expect(portalFrom({})).toBeNull()
    expect(
      portalFrom({ STRIPE_SECRET_KEY: 'rk_test_x', CHECKOUT_ORIGIN: ORIGIN })
    ).toBeNull()
    expect(
      portalFrom({
        STRIPE_SECRET_KEY: 'sk_live_x',
        PORTAL_CONFIGURATION: 'bpc_1',
        CHECKOUT_ORIGIN: ORIGIN,
      })
    ).toBeNull()
    expect(
      portalFrom({
        STRIPE_SECRET_KEY: 'rk_test_x',
        PORTAL_CONFIGURATION: 'bpc_1',
        CHECKOUT_ORIGIN: ORIGIN,
      })
    ).not.toBeNull()
  })
})
it('shows only the owner a complete paid-line inventory and recorded usage for the selected organisation', async () => {
  await order('o-a', 'cs_a')
  await order('o-b', 'cs_b', 'c9zzzz')
  const pilot = 'test:c7k2mq:cus_a'
  const ctx = {
    url: new URL(
      ORIGIN + '/api/accounts/' + ACCOUNT + '/billing/reconciliation'
    ),
    identity: { uid: 'u-1' },
    dir: { roleOf: async () => 'owner' },
    data: consoleData({ CHECKOUT_DB: db }),
    checkout: { BILLING_SHADOW: pilot },
  } as unknown as RouteContext
  const line = {
    quantity: 1,
    livemode: false,
    currency: 'aud',
    pricing: { price_details: { price: 'price_x' } },
    parent: {
      subscription_item_details: {
        subscription: 'sub_a',
        subscription_item: 'si_a',
        proration: false,
      },
    },
    period: { start: 1700000000, end: 1702592000 },
  }
  const invoice = {
    id: 'in_a',
    created: 1700000000,
    number: 'INV1',
    hosted_invoice_url: 'https://invoice.stripe.com/i/test',
    customer: 'cus_a',
    livemode: false,
    status: 'paid',
    currency: 'aud',
    amount_paid: 500,
    amount_due: 500,
    total: 600,
    starting_balance: -200,
    ending_balance: -100,
    amount_remaining: 0,
    post_payment_credit_notes_amount: 0,
    parent: {
      subscription_details: {
        subscription: 'sub_a',
        metadata: { order_id: 'o-a' },
      },
    },
    lines: { has_more: false, data: [line] },
  }
  const reader = {
    profile: async () => ({ card: null, canUpdate: false }),
    openMethod: async () => portalUrl,
    invoices: async (_customer: string, after?: string) =>
      after === 'in_unrelated'
        ? { data: [invoice], has_more: false }
        : {
            data: [{ ...invoice, id: 'in_unrelated', parent: null }],
            has_more: true,
          },
    invoice: async (id: string) =>
      id === 'in_a' ? invoice : { ...invoice, id, customer: 'cus_b' },
    session: async (id: string) => ({
      id,
      subscription: 'sub_a',
      customer: customers[id],
      livemode: false,
      mode: 'subscription',
      status: 'complete',
      metadata: { order_id: 'o-a' },
    }),
    subscription: async () => ({
      id: 'sub_a',
      customer: 'cus_a',
      livemode: false,
      status: 'active',
      metadata: { order_id: 'o-a' },
      items: { data: [{ id: 'si_a', quantity: 1, price: { id: 'price_x' } }] },
      latest_invoice: invoice,
    }),
  } as unknown as LegacyReader
  const route = shadowRoute(() => reader)
  const read = async () => (await route(new Request(ctx.url), ctx))!.json()
  await expect(read()).resolves.toEqual({
    accountId: ACCOUNT,
    state: 'observed',
    currency: 'AUD',
    latestInvoicesPaidMinor: 500,
    latestInvoicesCreditAppliedMinor: 100,
    periods: [
      {
        orderId: 'o-a',
        from: 1700000000000,
        paidThrough: 1702592000000,
        paidMinor: 500,
        creditAppliedMinor: 100,
      },
    ],
  })
  const originalUrl = ctx.url
  ctx.url = new URL(ORIGIN + '/api/accounts/' + ACCOUNT + '/billing/statement')
  await expect(read()).resolves.toMatchObject({
    state: 'observed',
    prepaidAudMinor: 0,
    invoices: [
      { reference: 'INV1', totalMinor: 600, paidMinor: 500, hosted: true },
    ],
  })
  const view = (id: string) => {
    const url = new URL(
      ORIGIN + '/api/accounts/' + ACCOUNT + '/billing/statement/' + id
    )
    return route(new Request(url), { ...ctx, url })
  }
  expect((await view('in_b'))?.status).toBe(404)
  expect((await view('in_a'))?.headers.get('location')).toBe(
    invoice.hosted_invoice_url
  )
  ctx.checkout = { BILLING_SHADOW: pilot, BILLING_SANDBOX_PORTAL: 'bpc_test' }
  ctx.url = new URL(ORIGIN + '/api/accounts/' + ACCOUNT + '/billing/portal')
  const open = (body: object) =>
    route(
      new Request(ctx.url, { method: 'POST', body: JSON.stringify(body) }),
      ctx
    )
  expect((await open({ order_id: 'o-a' }))?.status).toBe(400)
  expect(await (await open({}))!.json()).toEqual({ url: portalUrl })
  expect(
    await db
      .prepare("SELECT target FROM account_audit WHERE action='billing.portal'")
      .first('target')
  ).toBe(ACCOUNT)
  ctx.url = originalUrl
  invoice.amount_paid = 499
  await expect(read()).resolves.toEqual({ state: 'review', reason: 'invoice' })
  customers.cs_a = 'cus_b'
  await expect(read()).resolves.toEqual({
    state: 'review',
    reason: 'ownership',
  })
  ctx.checkout = {}
  await expect(read()).rejects.toMatchObject({ status: 404 })
  ctx.checkout = { BILLING_SHADOW: pilot }
  ctx.dir = { roleOf: async () => 'admin' } as unknown as AccountsDirectory
  await expect(read()).rejects.toMatchObject({ status: 403 })
  await expect(view('in_a')).rejects.toMatchObject({ status: 403 })
  ctx.url = new URL(
    ORIGIN + '/api/accounts/' + ACCOUNT + '/billing/usage?range=all'
  )
  const usage = () => handleSpend(new Request(ctx.url), ctx)
  await expect(usage()).rejects.toMatchObject({ status: 403 })
  ctx.dir = { roleOf: async () => 'owner' } as unknown as AccountsDirectory
  await db
    .prepare(
      "INSERT INTO credit_usage(transaction_id,account_id,kind,cents,created_at) VALUES('tx-2026-11-12',?,'claw_day',500,1)"
    )
    .bind(ACCOUNT)
    .run()
  expect(await (await usage())!.json()).toMatchObject({
    version: 1,
    accountId: ACCOUNT,
    timeZone: 'UTC',
    currency: 'AUD',
    nextCursor: null,
    days: [
      {
        date: '2026-11-12',
        computersMinor: 500,
        tokensMinor: null,
        backupsMinor: null,
        pending: true,
      },
    ],
  })
})

describe('paid computer orders', () => {
  function setup() {
    let role: Role | null = 'owner'
    const ctx = {
      url: new URL(ORIGIN + '/api/accounts/' + ACCOUNT + '/billing/computers'),
      identity: { uid: 'u-1' },
      dir: { roleOf: async () => role },
      data: consoleData({ CHECKOUT_DB: db }),
      checkout: {
        CHECKOUT_CATALOGUE: JSON.stringify([
          { sku: 'team-server', label: 'Team', price_id: 'price_x' },
        ]),
      },
    } as unknown as RouteContext
    const reads: string[] = []
    const item = {
      quantity: 1,
      price: { id: 'price_x', livemode: true },
      current_period_end: 4102444800,
    }
    const invoice = {
      id: 'in_x',
      customer: 'cus_a',
      livemode: true,
      created: 1700000000,
      total: 600,
      status: 'paid',
      number: 'INV1',
      currency: 'aud',
      parent: {
        subscription_details: {
          subscription: 'sub_a',
          metadata: { order_id: 'o-a' },
        },
      },
    }
    const sub = {
      id: 'sub_a',
      customer: 'cus_a',
      livemode: true,
      metadata: { order_id: 'o-a' },
      items: { data: [item], has_more: false },
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null as number | null,
      latest_invoice: invoice,
    }
    const session = {
      id: 'cs_a',
      customer: 'cus_a',
      livemode: true,
      metadata: { order_id: 'o-a' },
      mode: 'subscription',
      status: 'complete',
      subscription: sub,
    }
    const route = computerBillingRoute(() => async (id) => {
      reads.push(id)
      if (id !== 'cs_a') throw new Error('offline')
      return session as unknown as Stripe.Checkout.Session
    })
    const get = async () => (await route(new Request(ctx.url), ctx))!.json()
    return {
      ctx,
      reads,
      session,
      sub,
      invoice,
      item,
      get,
      setRole: (v: Role | null) => {
        role = v
      },
    }
  }

  it('returns only the account’s paid live checkouts, without provider IDs', async () => {
    await order('o-a', 'cs_a')
    await order('o-b', 'cs_b', 'c9zzzz')
    await order('o-test', 'cs_test', ACCOUNT, true, true)
    await order('o-unpaid', 'cs_unpaid', ACCOUNT, false)
    const { get, reads, sub, invoice, item, session } = setup()
    await expect(get()).resolves.toEqual({
      accountId: ACCOUNT,
      more: false,
      portalAvailable: false,
      orders: [
        {
          name: 'Helper',
          plan: 'Team',
          details: {
            renewal: 'on',
            periodEnd: 4102444800000,
            latest: {
              reference: 'INV1',
              status: 'paid',
              totalAudMinor: 600,
              issued: 1700000000000,
            },
          },
        },
      ],
    })
    expect(reads).toEqual(['cs_a'])
    sub.cancel_at = item.current_period_end + 86400
    await expect(get()).resolves.toMatchObject({
      orders: [{ details: { renewal: 'unknown' } }],
    })
    sub.cancel_at = item.current_period_end
    await expect(get()).resolves.toMatchObject({
      orders: [{ details: { renewal: 'off' } }],
    })
    sub.cancel_at = null
    sub.cancel_at_period_end = true
    await expect(get()).resolves.toMatchObject({
      orders: [{ details: { renewal: 'off' } }],
    })
    invoice.parent.subscription_details.metadata.order_id = 'o-other'
    await expect(get()).resolves.toMatchObject({
      orders: [{ details: { latest: null } }],
    })
    invoice.parent.subscription_details.metadata.order_id = 'o-a'
    invoice.customer = 'cus_b'
    await expect(get()).resolves.toMatchObject({
      orders: [{ details: { latest: null } }],
    })
    sub.customer = 'cus_b'
    await expect(get()).resolves.toMatchObject({ orders: [{ details: null }] })
    sub.customer = 'cus_a'
    item.price.id = 'price_other'
    await expect(get()).resolves.toMatchObject({ orders: [{ details: null }] })
    item.price.id = 'price_x'
    session.livemode = false
    await expect(get()).resolves.toMatchObject({ orders: [{ details: null }] })
  })

  it('requires ownership even after a provider read, and refuses pilot or selector overrides', async () => {
    await order('o-a', 'cs_a')
    const { get, setRole, reads, ctx, session } = setup()
    setRole('member')
    await expect(get()).rejects.toMatchObject({ status: 403 })
    setRole('owner')
    ctx.url.search = '?customer=cus_b'
    await expect(get()).rejects.toMatchObject({ status: 404 })
    ctx.url.search = ''
    ctx.checkout!.BILLING_SHADOW = 'live:c7k2mq:cus_a'
    await expect(get()).rejects.toMatchObject({ status: 404 })
    expect(reads).toEqual([])
    delete ctx.checkout!.BILLING_SHADOW
    const revoked = computerBillingRoute(() => async () => {
      setRole(null)
      return session as unknown as Stripe.Checkout.Session
    })
    await expect(revoked(new Request(ctx.url), ctx)).rejects.toMatchObject({
      status: 404,
    })
  })

  it('distinguishes no orders from missing provider data and bounds reads', async () => {
    const { get, reads } = setup()
    await expect(get()).resolves.toEqual({
      accountId: ACCOUNT,
      orders: [],
      more: false,
      portalAvailable: false,
    })
    for (let i = 0; i < 7; i++) await order('o-' + i, 'cs_' + i)
    await expect(get()).resolves.toMatchObject({
      more: true,
      orders: Array.from({ length: 5 }, () => ({ details: null })),
    })
    expect(reads).toHaveLength(5)
  })
})
