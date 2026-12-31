import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync, readdirSync } from 'node:fs'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  accountOrderStatus,
  accountProducts,
  australiaRegistered,
  createAccountOrder,
  firstBoxStatus,
  resumeAccountOrder,
  type CheckoutEnv,
} from './checkout'

// Native D1 + actual pinned Stripe SDK serialization. No provider network,
// customer data, real credentials or payment effects.
let mf: Miniflare
let db: D1Database
const origin = 'https://console.example'
const bodies = new Map<string, string>()
const requests: { key: string; body: string }[] = []
let lost = false
let providerStatus = 'open'
let mismatch = false
let subscribed = false
let priceAmount: number | undefined
const env = (): CheckoutEnv => ({
  CHECKOUT_DB: db,
  CHECKOUT_ORIGIN: origin,
  CHECKOUT_LIMITER: { limit: async () => ({ success: true }) },
  STRIPE_SECRET_KEY: 'rk_test_synthetic',
  STRIPE_PUBLISHABLE_KEY: 'pk_test_synthetic',
  STRIPE_WEBHOOK_SECRET: 'whsec_synthetic',
  CHECKOUT_CATALOGUE: JSON.stringify([
    {
      sku: 'personal',
      label: 'Personal',
      price_id: 'price_original',
      price_state: 'draft',
    },
  ]),
  GST_TAX_RATES: JSON.stringify({
    exclusive: 'txr_original',
    inclusive: 'txr_inclusive',
  }),
})
const input = (accountId: string | null = null) => ({
  accountId,
  uid: 'buyer',
  accountName: accountId ? undefined : 'Example',
  sku: 'personal',
  agentName: 'Helper',
  requestId: crypto.randomUUID(),
})
const rejectStatus = (status: number) => expect.objectContaining({ status })
beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() {return new Response("unused")} }',
      d1Databases: ['DB'],
    })
  )
  db = (await mf.getD1Database('DB')) as unknown as D1Database
  for (const file of readdirSync('worker/migrations')
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync('worker/migrations/' + file, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    const [plain, trigger] = sql.split('CREATE TRIGGER')
    for (const statement of plain.split(';').filter((s) => s.trim()))
      await db.prepare(statement).run()
    if (trigger) await db.prepare('CREATE TRIGGER' + trigger).run()
  }
})
afterAll(async () => {
  vi.unstubAllGlobals()
  await mf.dispose()
})
beforeEach(() => {
  lost = false
  mismatch = false
  subscribed = false
  priceAmount = undefined
  providerStatus = 'open'
  requests.length = 0
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname
    if (path.startsWith('/v1/prices/'))
      return Response.json({
        id: path.split('/').at(-1),
        active: true,
        livemode: false,
        type: 'recurring',
        currency: 'aud',
        unit_amount: priceAmount,
      })
    if (path === '/v1/checkout/sessions' && init?.method === 'POST') {
      const body = String(init.body)
      const p = new URLSearchParams(body)
      const id = p.get('metadata[order_id]')!
      const key = new Headers(init.headers).get('idempotency-key')!
      expect(new Headers(init.headers).get('stripe-version')).toBe(
        '2026-10-28.endive'
      )
      // Intent and complete immutable request precede any effect.
      const row = await db
        .prepare(
          'SELECT request_params, paid_at FROM checkout_orders WHERE id = ?'
        )
        .bind(id)
        .first<{ request_params: string; paid_at: number | null }>()
      expect(JSON.parse(row!.request_params).metadata.order_id).toBe(id)
      expect(row!.paid_at).toBeNull()
      if (bodies.has(key)) expect(body).toBe(bodies.get(key))
      bodies.set(key, body)
      requests.push({ key, body })
      if (lost) {
        lost = false
        return Response.json(
          { error: { type: 'api_error', message: 'synthetic lost response' } },
          { status: 503 }
        )
      }
      return Response.json({
        id: 'cs_' + id,
        livemode: false,
        metadata: { order_id: id },
      })
    }
    if (path.startsWith('/v1/checkout/sessions/cs_')) {
      const id = path.slice('/v1/checkout/sessions/cs_'.length)
      const row = await db
        .prepare('SELECT request_version FROM checkout_orders WHERE id = ?')
        .bind(id)
        .first<{ request_version: number }>()
      return Response.json({
        id: 'cs_' + id,
        livemode: false,
        metadata: { order_id: id },
        mode: 'subscription',
        ui_mode: row!.request_version === 2 ? 'embedded_page' : 'hosted_page',
        status: providerStatus,
        line_items: {
          data: [
            {
              price: { id: mismatch ? 'price_wrong' : 'price_original' },
              quantity: 1,
            },
          ],
        },
        client_secret: 'synthetic-private',
        url: 'https://checkout.stripe.com/c/existing',
        subscription: subscribed ? 'sub_' + id : null,
      })
    }
    if (path.startsWith('/v1/subscriptions/sub_')) {
      const id = path.slice('/v1/subscriptions/sub_'.length)
      return Response.json({
        id: 'sub_' + id,
        livemode: false,
        metadata: { order_id: id },
        status: 'active',
        items: { data: [{ price: { id: 'price_original' }, quantity: 1 }] },
        latest_invoice: { livemode: false, status: 'paid' },
      })
    }
    throw new Error('Unexpected provider call')
  })
})

describe('durable integrated checkout', () => {
  it('admits once without creating a session, including concurrent and lost-response retries', async () => {
    const e = env(),
      i = input()
    const [a, b] = await Promise.all([
      createAccountOrder(e, i),
      createAccountOrder(e, i),
    ])
    expect(a).toEqual(b)
    expect(await createAccountOrder(e, i)).toEqual(a)
    expect(requests).toHaveLength(0)
    expect(
      await db
        .prepare('SELECT count(*) n FROM checkout_orders WHERE request_id = ?')
        .bind(i.requestId)
        .first('n')
    ).toBe(1)
    await expect(
      createAccountOrder(e, { ...i, agentName: 'Changed' })
    ).rejects.toEqual(rejectStatus(409))
    await expect(
      createAccountOrder(e, { ...i, accountId: 'c7k2mq' })
    ).rejects.toEqual(rejectStatus(409))
    await expect(
      createAccountOrder(e, { ...i, requestId: '' })
    ).rejects.toEqual(rejectStatus(400))
  })
  it('replays exact same SDK bytes/key after uncertain provider and DB acknowledgement loss despite config changes', async () => {
    const e = env(),
      i = input()
    const { order_id: id } = await createAccountOrder(e, i)
    lost = true
    await expect(resumeAccountOrder(e, i.uid, id)).rejects.toThrow()
    await db
      .prepare(
        "CREATE TRIGGER lose_session_ack BEFORE UPDATE OF session_id ON checkout_orders BEGIN SELECT RAISE(ABORT, 'synthetic DB outage'); END"
      )
      .run()
    const changed = {
      ...e,
      CHECKOUT_CATALOGUE: '[]',
      CHECKOUT_ORIGIN: 'https://changed.example',
      CHECKOUT_COUPONS: '{}',
      GST_TAX_RATES: JSON.stringify({
        exclusive: 'txr_changed',
        inclusive: 'txr_changed',
      }),
    }
    await expect(resumeAccountOrder(changed, i.uid, id)).rejects.toThrow()
    await db.prepare('DROP TRIGGER lose_session_ack').run()
    expect(await resumeAccountOrder(changed, i.uid, id)).toEqual({
      state: 'hosted',
      url: 'https://checkout.stripe.com/c/existing',
    })
    expect(requests).toHaveLength(3)
    expect(new Set(requests.map((r) => r.key))).toEqual(
      new Set(['checkout-v3-' + id])
    )
    expect(new Set(requests.map((r) => r.body)).size).toBe(1)
    // Stripe's own payment page (17 Nov 2026): back to the order
    // page when paid, to the plan page on cancel.
    const params = new URLSearchParams(requests[0].body)
    expect(params.get('ui_mode')).toBe('hosted_page')
    expect(params.get('success_url')).toBe(origin + '/purchase/' + id)
    expect(params.get('cancel_url')).toBe(origin + '/')
    expect(params.get('return_url')).toBeNull()
    expect(params.get('redirect_on_completion')).toBeNull()
    expect(params.get('line_items[0][tax_rates][0]')).toBe('txr_original')
    expect(params.get('payment_method_collection')).toBe('if_required')
    expect(params.get('adaptive_pricing[enabled]')).toBe('false')
    await resumeAccountOrder(changed, i.uid, id)
    expect(requests).toHaveLength(3)
    await expect(
      db
        .prepare('UPDATE checkout_orders SET request_params = ? WHERE id = ?')
        .bind('{}', id)
        .run()
    ).rejects.toThrow('immutable')
  })
  it('lets Stripe Tax decide GST from the billing address when STRIPE_TAX is automatic', async () => {
    const e = { ...env(), STRIPE_TAX: 'automatic' },
      i = input()
    const { order_id: id } = await createAccountOrder(e, i)
    await resumeAccountOrder(e, i.uid, id)
    const params = new URLSearchParams(requests[0].body)
    expect(params.get('automatic_tax[enabled]')).toBe('true')
    expect(params.get('billing_address_collection')).toBe('required')
    expect(params.get('tax_id_collection[enabled]')).toBe('true')
    // No fixed rate: a buyer abroad pays no GST.
    expect(params.get('line_items[0][tax_rates][0]')).toBeNull()
    await expect(
      createAccountOrder({ ...env(), STRIPE_TAX: 'on' }, input())
    ).rejects.toEqual(rejectStatus(503))
  })
  it('sees the Australian tax registration only when Stripe lists an active one', async () => {
    const Stripe = (await import('stripe')).default
    for (const [data, status, found] of [
      [[{ country: 'AU', status: 'active' }], 200, true],
      [[{ country: 'NZ', status: 'active' }], 200, false],
      [[], 200, false],
      [[], 403, false],
    ] as const) {
      vi.stubGlobal('fetch', async (url: string) => {
        const u = new URL(url)
        expect(u.pathname).toBe('/v1/tax/registrations')
        expect(u.searchParams.get('status')).toBe('active')
        return Response.json(
          status === 200
            ? { object: 'list', data, has_more: false }
            : { error: { type: 'invalid_request_error', message: 'no right' } },
          { status }
        )
      })
      // The SDK keeps the fetch it is made with.
      const stripe = new Stripe('rk_test_synthetic', {
        httpClient: Stripe.createFetchHttpClient(),
        maxNetworkRetries: 0,
      })
      expect(await australiaRegistered(stripe)).toBe(found)
    }
  })
  it('never discloses secrets in status; first buyer retains access after the webhook binds the new account', async () => {
    const e = env(),
      i = input()
    const { order_id: id } = await createAccountOrder(e, i)
    await expect(resumeAccountOrder(e, 'outsider', id)).rejects.toEqual(
      rejectStatus(404)
    )
    await resumeAccountOrder(e, i.uid, id)
    await db
      .prepare('UPDATE checkout_orders SET account_id = ? WHERE id = ?')
      .bind('c7k2mq', id)
      .run()
    expect((await resumeAccountOrder(e, i.uid, id)).state).toBe('hosted')
    expect(await accountOrderStatus(e, 'c7k2mq', id)).toEqual({
      status: 'pending',
      setup: 'pending',
    })
    expect(JSON.stringify(await firstBoxStatus(e, i.uid, id))).not.toContain(
      'synthetic-private'
    )
    await expect(resumeAccountOrder(e, i.uid, id, 'cother')).rejects.toEqual(
      rejectStatus(404)
    )
    mismatch = true
    await expect(resumeAccountOrder(e, i.uid, id)).rejects.toEqual(
      rejectStatus(502)
    )
  })
  it('separates completed session from confirmed payment and runner setup, without browser fulfilment', async () => {
    const e = env(),
      i = input('c7k2mq')
    const { order_id: id } = await createAccountOrder(e, i)
    await resumeAccountOrder(e, i.uid, id, i.accountId!)
    providerStatus = 'complete'
    expect(await resumeAccountOrder(e, i.uid, id, i.accountId!)).toEqual({
      state: 'complete',
    })
    expect(await accountOrderStatus(e, i.accountId!, id)).toEqual({
      status: 'pending',
      setup: 'pending',
    })
    subscribed = true
    expect(await accountOrderStatus(e, i.accountId!, id)).toEqual({
      status: 'confirmed',
      setup: 'pending',
    })
    for (const [runner, setup] of [
      ['building', 'in_progress'],
      ['halted', 'stopped'],
      ['built', 'ready'],
    ]) {
      await db
        .prepare(
          'INSERT INTO runner_orders(order_id,state,stage,updated_at) VALUES (?,?,1,1) ON CONFLICT(order_id) DO UPDATE SET state=excluded.state'
        )
        .bind(id, runner)
        .run()
      expect((await accountOrderStatus(e, i.accountId!, id)).setup).toBe(setup)
    }
    expect(
      await db
        .prepare('SELECT paid_at FROM checkout_orders WHERE id = ?')
        .bind(id)
        .first('paid_at')
    ).toBeNull()
    expect(
      await db.prepare('SELECT count(*) n FROM stripe_events').first('n')
    ).toBe(0)
    providerStatus = 'expired'
    expect(await resumeAccountOrder(e, i.uid, id, i.accountId!)).toEqual({
      state: 'expired',
    })
    expect(requests).toHaveLength(1)
  })
  it('refuses uncertain effects beyond 23 hours, mode changes, missing/wrong public key and missing limiter', async () => {
    const e = env(),
      i = input()
    for (const key of ['', 'pk_live_synthetic', 'sk_test_synthetic'])
      await expect(
        createAccountOrder({ ...e, STRIPE_PUBLISHABLE_KEY: key }, i)
      ).rejects.toEqual(rejectStatus(503))
    const { order_id: id } = await createAccountOrder(e, i)
    await expect(
      resumeAccountOrder({ ...e, CHECKOUT_LIMITER: undefined }, i.uid, id)
    ).rejects.toEqual(rejectStatus(503))
    await expect(
      resumeAccountOrder(
        {
          ...e,
          STRIPE_SECRET_KEY: 'rk_live_synthetic',
          STRIPE_PUBLISHABLE_KEY: 'pk_live_synthetic',
        },
        i.uid,
        id
      )
    ).rejects.toEqual(rejectStatus(409))
    await db
      .prepare('UPDATE checkout_orders SET created_at = ? WHERE id = ?')
      .bind(Date.now() - 23 * 3600000, id)
      .run()
    await expect(resumeAccountOrder(e, i.uid, id)).rejects.toEqual(
      rejectStatus(409)
    )
    expect(requests).toHaveLength(0)
  })
  it('sends an account order back to the plan page on cancel', async () => {
    const e = env(),
      i = input('c7k2mq')
    const { order_id: id } = await createAccountOrder(e, i)
    await resumeAccountOrder(e, i.uid, id, i.accountId!)
    const params = new URLSearchParams(requests[0].body)
    expect(params.get('success_url')).toBe(
      origin + '/purchase/' + id + '?account=c7k2mq'
    )
    expect(params.get('cancel_url')).toBe(origin + '/create-agent')
  })
  it('keeps an embedded order made before the full Stripe page on its embedded form', async () => {
    const e = env(),
      id = crypto.randomUUID()
    await db
      .prepare(
        "INSERT INTO checkout_orders(id,capability_hash,sku,price_id,created_at,origin,created_by,account_name,request_version,request_params,request_id,selection,request_livemode) VALUES (?,'h','personal','price_original',?,?,'buyer','Example',2,?,?,'[]',0)"
      )
      .bind(
        id,
        Date.now(),
        origin,
        JSON.stringify({
          mode: 'subscription',
          ui_mode: 'embedded_page',
          metadata: { order_id: id },
          return_url: origin + '/purchase/' + id,
        }),
        crypto.randomUUID()
      )
      .run()
    expect(await resumeAccountOrder(e, 'buyer', id)).toEqual({
      state: 'embedded',
      client_secret: 'synthetic-private',
      publishable_key: 'pk_test_synthetic',
    })
    expect(requests.map((r) => r.key)).toEqual(['checkout-v2-' + id])
  })
  it('keeps known legacy hosted sessions and refuses to replace unknown historical effects', async () => {
    const e = env(),
      id = crypto.randomUUID()
    await db
      .prepare(
        "INSERT INTO checkout_orders(id,capability_hash,sku,price_id,created_at,origin,created_by,account_name,session_id) VALUES (?,'h','personal','price_original',?,?,'buyer','Example',?)"
      )
      .bind(id, Date.now(), origin, 'cs_' + id)
      .run()
    expect(await resumeAccountOrder(e, 'buyer', id)).toEqual({
      state: 'hosted',
      url: 'https://checkout.stripe.com/c/existing',
    })
    await db
      .prepare('UPDATE checkout_orders SET session_id = NULL WHERE id = ?')
      .bind(id)
      .run()
    await expect(resumeAccountOrder(e, 'buyer', id)).rejects.toEqual(
      rejectStatus(409)
    )
    expect(requests).toHaveLength(0)
  })
  it('shows each plan with its sub line, price, GST, AI allowance (never its cost) and cancel terms', async () => {
    const priced = (portal?: string): CheckoutEnv => ({
      ...env(),
      CHECKOUT_CATALOGUE: JSON.stringify([
        {
          sku: 'personal',
          label: 'Personal',
          price_id: 'price_original',
          price_state: 'locked',
          price_aud_month: 865,
          router_budget_aud_month: 20,
          summary: 'Your own managed AI agent.',
        },
        {
          sku: 'team-server',
          label: 'Team server',
          price_id: 'price_team',
          price_aud_month: null,
          router_budget_aud_month: null,
        },
      ]),
      ...(portal ? { PORTAL_CONFIGURATION: portal } : {}),
    })
    expect(await accountProducts(priced('bpc_synthetic'))).toEqual([
      {
        sku: 'personal',
        label: 'Personal',
        summary: 'Your own managed AI agent.',
        price_aud_month: 865,
        gst_percent: 10,
        ai_allowance: true,
        cancel_anytime: true,
        on_sale: true,
      },
      {
        sku: 'team-server',
        label: 'Team server',
        cancel_anytime: true,
        on_sale: true,
      },
    ])
    // No GST rates placed: the plan shows no GST; no portal: no cancel line.
    const plain = { ...priced(), GST_TAX_RATES: undefined }
    expect((await accountProducts(plain))[0]).toEqual(
      expect.objectContaining({ gst_percent: 0, cancel_anytime: false })
    )
    // Stripe Tax: GST for buyers in Australia only, and the plan says so.
    expect(
      (await accountProducts({ ...plain, STRIPE_TAX: 'automatic' }))[0]
    ).toEqual(
      expect.objectContaining({ gst_percent: 10, gst_australia_only: true })
    )
    expect((await accountProducts(priced()))[0].gst_australia_only).toBe(
      undefined
    )
    await expect(
      accountProducts({
        ...env(),
        CHECKOUT_CATALOGUE: JSON.stringify([
          {
            sku: 'personal',
            label: 'Personal',
            price_id: 'price_original',
            price_aud_month: -1,
          },
        ]),
      })
    ).rejects.toEqual(expect.objectContaining({ status: 503 }))
  })
  it('starts no order when the Stripe price differs from the shown price', async () => {
    const e = {
      ...env(),
      CHECKOUT_CATALOGUE: JSON.stringify([
        {
          sku: 'personal',
          label: 'Personal',
          price_id: 'price_original',
          price_state: 'draft',
          price_aud_month: 865,
        },
      ]),
    }
    priceAmount = 90000
    await expect(createAccountOrder(e, input())).rejects.toEqual(
      rejectStatus(503)
    )
    priceAmount = 86500
    await expect(createAccountOrder(e, input())).resolves.toEqual({
      order_id: expect.any(String),
    })
  })
})
