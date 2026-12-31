import {
  Miniflare,
  convertV4MiniflareOptions,
  type LegacyWorkerOptions,
  type Request as RuntimeRequest,
  Response as RuntimeResponse,
} from 'miniflare'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  createTopUp,
  salePacks,
  type CreditsEnv,
  creditsMode,
  ensureContract,
  linkExistingContract,
} from './credits'
import { installation } from './installation'

// The real Worker, a real D1, and the Stripe and Metronome wire boundary.
const origin = 'https://console.example'
const secret = 'whsec_synthetic'
const RATE_CARD = '11111111-1111-4111-8111-111111111111'
const PRODUCT = '22222222-2222-4222-8222-222222222222'
const AUD = installation.sandboxCreditType
const TOPUP = '0b0e7d3c-1111-4222-8333-444455556666'
let mf: Miniflare
let options: { workers: LegacyWorkerOptions[] }
let db: Awaited<ReturnType<Miniflare['getD1Database']>>
// Provider state the fakes read.
let paymentStatus = 'paid'
let amountTotal = 5000
let amountTax: number | undefined
let loseEditResponse = false
let metronomeDown = false
type Item = { amount: number; starting_at: string; ending_before: string }
type Edit = {
  customer_id: string
  contract_id: string
  uniqueness_key: string
  add_commits: {
    name: string
    type: string
    product_id: string
    invoice_schedule?: unknown
    access_schedule: { credit_type_id: string; schedule_items: Item[] }
  }[]
}
type Row = {
  commit_id: string | null
  paid_at: number | null
  failed_at: number | null
}
type Credit = {
  uniqueness_key: string
  add_credits: {
    product_id: string
    name: string
    priority: number
    applicable_product_ids: string[]
    access_schedule: { credit_type_id: string; schedule_items: Item[] }
  }[]
}
const credits = new Map<string, Credit>()
const edits: Edit[] = []
const commits = new Map<string, { id: string; name: string }>()
const calls: string[] = []

let purchaseSession: object | undefined
async function event(
  id: string,
  type = 'checkout.session.completed',
  live = false
) {
  const payload = JSON.stringify({
    id,
    object: 'event',
    type,
    livemode: live,
    data: {
      object: {
        id: 'cs_topup',
        object: 'checkout.session',
        mode: 'payment',
        livemode: live,
        metadata: { topup_id: TOPUP, account_id: 'c7k2mq' },
      },
    },
  })
  const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
    payload,
    secret,
  })
  return mf.dispatchFetch(origin + '/webhooks/stripe', {
    method: 'POST',
    headers: { 'stripe-signature': signature },
    body: payload,
  })
}
const topup = () =>
  db
    .prepare('SELECT * FROM credit_topups WHERE id = ?')
    .bind(TOPUP)
    .first<Row>()

beforeAll(async () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'credits-proof-'))
  const config = resolve(dir, 'wrangler.json')
  writeFileSync(
    config,
    JSON.stringify({
      name: 'credits-proof',
      main: resolve('worker/index.ts'),
      compatibility_date: '2026-10-01',
    })
  )
  execFileSync(
    'pnpm',
    [
      'exec',
      'wrangler',
      'deploy',
      '--dry-run',
      '--config',
      config,
      '--outdir',
      dir,
    ],
    { stdio: 'pipe', timeout: 60000 }
  )
  options = {
    workers: [
      {
        name: 'credits',
        modules: true,
        scriptPath: resolve(dir, 'index.js'),
        modulesRoot: dir,
        compatibilityDate: '2026-10-01',
        d1Databases: { CHECKOUT_DB: 'orders' },
        kvNamespaces: ['CLAWS'],
        queueProducers: { PROVISIONING_QUEUE: 'provisioning' },
        serviceBindings: { ASSETS: () => new RuntimeResponse('asset') },
        bindings: {
          CHECKOUT_ORIGIN: origin,
          STRIPE_SECRET_KEY: 'sk_test_synthetic',
          STRIPE_WEBHOOK_SECRET: secret,
          CREDITS_MODE: 'sandbox',
          METRONOME_API_KEY: 'synthetic',
          METRONOME_CONFIG: JSON.stringify({
            rate_card_id: RATE_CARD,
            credit_product_id: PRODUCT,
            credit_type_id: AUD,
          }),
          CREDIT_PACKS: JSON.stringify([
            {
              sku: 'credits-50',
              label: 'A$50',
              price_id: 'price_pack50',
              price_cents: 5000,
              commit_cents: 4545,
            },
          ]),
        },
        outboundService: async (request: RuntimeRequest) => {
          const url = new URL(request.url)
          calls.push(url.hostname + url.pathname)
          if (url.hostname === 'api.stripe.com') {
            if (
              url.pathname === '/v1/checkout/sessions/cs_topup' &&
              purchaseSession
            )
              return RuntimeResponse.json(purchaseSession)
            if (url.pathname === '/v1/checkout/sessions/cs_topup')
              return RuntimeResponse.json({
                id: 'cs_topup',
                mode: 'payment',
                livemode: false,
                currency: 'aud',
                amount_total: amountTotal,
                ...(amountTax === undefined
                  ? {}
                  : { total_details: { amount_tax: amountTax } }),
                payment_status: paymentStatus,
                metadata: { topup_id: TOPUP, account_id: 'c7k2mq' },
              })
            throw new Error('Unexpected Stripe request: ' + request.url)
          }
          if (url.hostname !== 'api.metronome.com')
            throw new Error('Unexpected external network: ' + url.hostname)
          expect(request.headers.get('authorization')).toBe('Bearer synthetic')
          if (metronomeDown)
            return RuntimeResponse.json({ message: 'down' }, { status: 500 })
          if (url.pathname === '/v1/customers' && request.method === 'GET')
            return RuntimeResponse.json({ data: [], next_page: null })
          if (url.pathname === '/v1/customers')
            return RuntimeResponse.json({ data: { id: 'cust-1' } })
          if (url.pathname === '/v2/contracts/list')
            return RuntimeResponse.json({ data: [] })
          if (url.pathname === '/v1/contracts/create')
            return RuntimeResponse.json({ data: { id: 'contract-1' } })
          if (url.pathname === '/v2/contracts/edit') {
            const raw = (await request.json()) as Edit & Partial<Credit>
            if (raw.add_credits) {
              if (credits.has(raw.uniqueness_key))
                return RuntimeResponse.json(
                  { message: 'Uniqueness key already exists' },
                  { status: 409 }
                )
              credits.set(raw.uniqueness_key, raw as Credit)
              return RuntimeResponse.json({ data: { edit: {} } })
            }
            const body = raw
            edits.push(body)
            if (commits.has(body.uniqueness_key))
              return RuntimeResponse.json(
                { message: 'Uniqueness key already exists' },
                { status: 409 }
              )
            const made = {
              id: 'commit-' + edits.length,
              name: body.add_commits[0].name,
            }
            commits.set(body.uniqueness_key, made)
            if (loseEditResponse) {
              loseEditResponse = false
              return RuntimeResponse.json({ message: 'lost' }, { status: 500 })
            }
            return RuntimeResponse.json({
              data: { edit: { add_commits: [made] } },
            })
          }
          if (url.pathname === '/v2/contracts/get')
            return RuntimeResponse.json({
              data: { commits: [...commits.values()] },
            })
          throw new Error('Unexpected Metronome request: ' + request.url)
        },
      },
    ],
  }
  mf = new Miniflare(convertV4MiniflareOptions(options))
  db = await mf.getD1Database('CHECKOUT_DB', 'credits')
  for (const file of [
    '0001_checkout.sql',
    '0002_order_account.sql',
    '0003_account_audit.sql',
    '0004_credit_topups.sql',
    '0008_embedded_checkout.sql',
  ]) {
    const migration = readFileSync(`worker/migrations/${file}`, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    await db.batch(
      migration
        .split(/;(?!\s*END;)/)
        .filter((sql) => sql.trim())
        .map((sql) => db.prepare(sql))
    )
  }
}, 90000)
afterAll(async () => {
  await mf?.dispose()
})

async function freshTopUp() {
  await db.batch([
    db.prepare('DELETE FROM credit_events'),
    db.prepare('DELETE FROM credit_topups'),
  ])
  await db
    .prepare(
      "INSERT INTO credit_topups(id, account_id, created_by, sku, price_id, price_cents, commit_cents, created_at, session_id) VALUES (?, 'c7k2mq', 'u-1', 'credits-50', 'price_pack50', 5000, 4545, ?, 'cs_topup')"
    )
    .bind(TOPUP, Date.now())
    .run()
  edits.length = 0
  commits.clear()
  calls.length = 0
  paymentStatus = 'paid'
  amountTotal = 5000
  amountTax = undefined
}

describe.sequential(
  'credit top-up webhook: Stripe payment to Metronome commit',
  () => {
    it('adds one 2-year commit of the price less GST, with no Metronome invoice', async () => {
      await freshTopUp()
      expect((await event('evt_paid')).status).toBe(200)
      expect(edits).toHaveLength(1)
      const commit = edits[0].add_commits[0]
      expect(edits[0]).toMatchObject({
        customer_id: 'cust-1',
        contract_id: 'contract-1',
        uniqueness_key: 'topup-' + TOPUP,
      })
      expect(commit).toMatchObject({ type: 'PREPAID', product_id: PRODUCT })
      expect(commit.invoice_schedule).toBeUndefined()
      const item = commit.access_schedule.schedule_items[0]
      expect(commit.access_schedule.credit_type_id).toBe(AUD)
      expect(item.amount).toBe(45.45)
      const start = new Date(item.starting_at)
      const end = new Date(item.ending_before)
      expect(start.getUTCMinutes()).toBe(0)
      expect(end.getUTCFullYear() - start.getUTCFullYear()).toBe(2)
      expect(end.getUTCMonth()).toBe(start.getUTCMonth())
      const row = (await topup())!
      expect(row.commit_id).toBe('commit-1')
      expect(row.paid_at).toBeTypeOf('number')
      expect(
        await db
          .prepare(
            'SELECT metronome_contract_id FROM credit_accounts WHERE account_id = ?'
          )
          .bind('c7k2mq')
          .first('metronome_contract_id')
      ).toBe('contract-1')
    })

    it('does nothing more for a repeat or a second event of the same top-up', async () => {
      expect((await event('evt_paid')).status).toBe(200)
      expect(
        (await event('evt_other', 'checkout.session.async_payment_succeeded'))
          .status
      ).toBe(200)
      expect(edits).toHaveLength(1)
      expect(calls.filter((c) => c.startsWith('api.metronome.com'))).toEqual([
        'api.metronome.com/v1/customers',
        'api.metronome.com/v1/customers',
        'api.metronome.com/v2/contracts/list',
        'api.metronome.com/v1/contracts/create',
        'api.metronome.com/v2/contracts/edit',
      ])
    })

    it('recovers a lost Metronome answer by the uniqueness key, never a second commit', async () => {
      await freshTopUp()
      loseEditResponse = true
      expect((await event('evt_lost')).status).toBe(503)
      expect((await topup())!.commit_id).toBeNull()
      expect((await event('evt_lost')).status).toBe(200)
      expect(commits.size).toBe(1)
      expect((await topup())!.commit_id).toBe('commit-1')
    })

    it('adds nothing while the payment is not paid, and marks a failed payment', async () => {
      await freshTopUp()
      paymentStatus = 'unpaid'
      expect((await event('evt_wait')).status).toBe(200)
      expect(
        (await event('evt_fail', 'checkout.session.async_payment_failed'))
          .status
      ).toBe(200)
      expect(edits).toHaveLength(0)
      const row = (await topup())!
      expect(row.commit_id).toBeNull()
      expect(row.failed_at).toBeTypeOf('number')
    })

    it('refuses a session whose amount does not match the pack', async () => {
      await freshTopUp()
      amountTotal = 500
      expect((await event('evt_cheap')).status).toBe(502)
      expect(edits).toHaveLength(0)
    })

    it('refuses an unknown top-up and a bad signature', async () => {
      await freshTopUp()
      await db.prepare('DELETE FROM credit_topups').run()
      expect((await event('evt_unknown')).status).toBe(400)
      expect(
        (
          await mf.dispatchFetch(origin + '/webhooks/stripe', {
            method: 'POST',
            headers: { 'stripe-signature': 't=1,v1=forged' },
            body: '{}',
          })
        ).status
      ).toBe(400)
      expect(edits).toHaveLength(0)
    })

    it('with Stripe Tax, credits the price less the GST Stripe charged: all of it abroad', async () => {
      const taxed = async (tax: number) => {
        await freshTopUp()
        amountTax = tax
        expect((await event('evt_tax_' + tax)).status).toBe(200)
        return edits[0].add_commits[0].access_schedule.schedule_items[0].amount
      }
      await mf.setOptions(
        convertV4MiniflareOptions({
          ...options,
          workers: [
            {
              ...options.workers[0],
              bindings: {
                ...options.workers[0].bindings,
                STRIPE_TAX: 'automatic',
              },
            },
          ],
        })
      )
      db = await mf.getD1Database('CHECKOUT_DB', 'credits')
      expect(await taxed(455)).toBe(45.45)
      expect(await taxed(0)).toBe(50)
      expect((await topup())!.commit_id).toBe('commit-1')
      await mf.setOptions(convertV4MiniflareOptions(options))
      db = await mf.getD1Database('CHECKOUT_DB', 'credits')
    })

    it('verifies a signed live-mode custom purchase and grants only principal once', async () => {
      await mf.setOptions(
        convertV4MiniflareOptions({
          ...options,
          workers: [
            {
              ...options.workers[0],
              bindings: {
                ...options.workers[0].bindings,
                STRIPE_SECRET_KEY: 'rk_live_synthetic',
                CREDITS_MODE: 'live',
                STRIPE_TAX: 'automatic',
              },
            },
          ],
        })
      )
      db = await mf.getD1Database('CHECKOUT_DB', 'credits')
      try {
        await freshTopUp()
        await db
          .prepare(
            "UPDATE credit_topups SET sku='credit-v0-2500',price_id='prod_credit',price_cents=3250,commit_cents=2500 WHERE id=?"
          )
          .bind(TOPUP)
          .run()
        const line = (amount: number, product: object) => ({
          currency: 'aud',
          quantity: 1,
          amount_discount: 0,
          amount_tax: amount / 10,
          amount_total: amount + amount / 10,
          amount_subtotal: amount,
          price: { product, tax_behavior: 'exclusive', unit_amount: amount },
        })
        const fee = { id: 'prod_fee', metadata: { credit_fee: 'wrong' } }
        purchaseSession = {
          id: 'cs_topup',
          livemode: true,
          mode: 'payment',
          status: 'complete',
          payment_status: 'paid',
          currency: 'aud',
          client_reference_id: TOPUP,
          metadata: { topup_id: TOPUP, account_id: 'c7k2mq' },
          automatic_tax: { enabled: true, status: 'complete' },
          amount_subtotal: 3250,
          amount_total: 3575,
          total_details: {
            amount_shipping: 0,
            amount_discount: 0,
            amount_tax: 325,
          },
          line_items: {
            has_more: false,
            data: [line(2500, { id: 'prod_credit' }), line(750, fee)],
          },
        }
        expect((await event('evt_wrong', undefined, true)).status).toBe(502)
        expect(edits).toHaveLength(0)
        fee.metadata.credit_fee = TOPUP
        expect((await event('evt_custom', undefined, true)).status).toBe(200)
        expect((await event('evt_custom', undefined, true)).status).toBe(200)
        expect(edits).toHaveLength(1)
        expect(
          edits[0].add_commits[0].access_schedule.schedule_items[0].amount
        ).toBe(25)
      } finally {
        purchaseSession = undefined
        await mf.setOptions(convertV4MiniflareOptions(options))
        db = await mf.getD1Database('CHECKOUT_DB', 'credits')
      }
    })

    it('fails closed when credits are not configured', async () => {
      await freshTopUp()
      await mf.setOptions(
        convertV4MiniflareOptions({
          ...options,
          workers: [
            {
              ...options.workers[0],
              bindings: {
                ...options.workers[0].bindings,
                CREDITS_MODE: 'live',
              },
            },
          ],
        })
      )
      db = await mf.getD1Database('CHECKOUT_DB', 'credits')
      expect((await event('evt_live_mode')).status).toBe(503)
      expect(edits).toHaveLength(0)
      expect((await topup())!.commit_id).toBeNull()
    })
  }
)

describe.sequential('a paid plan meters its account', () => {
  const ORDER = '7c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5'
  const plain = '6b1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5'
  async function paid(id: string, order: string) {
    const payload = JSON.stringify({
      id,
      object: 'event',
      type: 'invoice.paid',
      livemode: false,
      data: {
        object: {
          id: 'in_synthetic',
          livemode: false,
          parent: {
            subscription_details: {
              metadata: { order_id: order },
              subscription: 'sub_synthetic',
            },
          },
        },
      },
    })
    const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret,
    })
    return mf.dispatchFetch(origin + '/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': signature },
      body: payload,
    })
  }
  const metered = () =>
    db
      .prepare('SELECT * FROM credit_accounts WHERE account_id = ?')
      .bind('c9x4ab')
      .first()
  beforeAll(async () => {
    // The sandbox credits set-up (an earlier test turned it off).
    await mf.setOptions(convertV4MiniflareOptions(options))
    db = await mf.getD1Database('CHECKOUT_DB', 'credits')
    await db.batch([
      db
        .prepare(
          "INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin, account_id, created_by, agent_name) VALUES (?, 'h', 'team-server', 'price_x', 1, ?, 'c9x4ab', 'u-1', 'Arc')"
        )
        .bind(ORDER, origin),
      db
        .prepare(
          "INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin) VALUES (?, 'h', 'personal', 'price_x', 1, ?)"
        )
        .bind(plain, origin),
    ])
  })

  it('never fails the plan webhook when Metronome is down; the next paid invoice meters it', async () => {
    calls.length = 0
    metronomeDown = true
    expect((await paid('evt_plan_down', ORDER)).status).toBe(200)
    metronomeDown = false
    expect(await metered()).toBeNull()
    expect((await paid('evt_plan_1', ORDER)).status).toBe(200)
    expect(await metered()).toMatchObject({
      metronome_customer_id: 'cust-1',
      metronome_contract_id: 'contract-1',
    })
  })

  it('makes no second customer or contract on a later invoice', async () => {
    calls.length = 0
    expect((await paid('evt_plan_2', ORDER)).status).toBe(200)
    expect(calls.filter((c) => c.startsWith('api.metronome.com'))).toEqual([])
  })

  it('meters no order that has no account yet', async () => {
    calls.length = 0
    expect((await paid('evt_plain', plain)).status).toBe(200)
    expect(calls.filter((c) => c.startsWith('api.metronome.com'))).toEqual([])
  })
})

describe.sequential('a paid plan month adds its AI allowance', () => {
  const AI = '33333333-3333-4333-8333-333333333333'
  const ALLOW = '44444444-4444-4444-8444-444444444444'
  const ORDER = '8c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5'
  const OTHER = '9c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5'
  // 16 Nov 2026 06:43:20 UTC to 16 Dec 2026 06:43:20 UTC.
  const start = 1794811400
  const end = start + 30 * 86400
  async function paid(id: string, invoice: string, order = ORDER) {
    const payload = JSON.stringify({
      id,
      object: 'event',
      type: 'invoice.paid',
      livemode: false,
      data: {
        object: {
          id: invoice,
          livemode: false,
          lines: { data: [{ period: { start, end } }] },
          parent: {
            subscription_details: {
              metadata: { order_id: order },
              subscription: 'sub_allowance',
            },
          },
        },
      },
    })
    const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret,
    })
    return mf.dispatchFetch(origin + '/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': signature },
      body: payload,
    })
  }
  beforeAll(async () => {
    await mf.setOptions(
      convertV4MiniflareOptions({
        ...options,
        workers: [
          {
            ...options.workers[0],
            bindings: {
              ...options.workers[0].bindings,
              METRONOME_CONFIG: JSON.stringify({
                rate_card_id: RATE_CARD,
                credit_product_id: PRODUCT,
                credit_type_id: AUD,
                ai_product_id: AI,
                allowance_product_id: ALLOW,
              }),
              CHECKOUT_CATALOGUE: JSON.stringify([
                {
                  sku: 'team-server',
                  label: 'Ultra',
                  price_id: 'price_x',
                  price_state: 'locked',
                  price_aud_month: 13940,
                  router_budget_aud_month: 2010,
                },
              ]),
            },
          },
        ],
      })
    )
    db = await mf.getD1Database('CHECKOUT_DB', 'credits')
    await db.batch([
      db
        .prepare(
          "INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin, account_id, created_by, agent_name) VALUES (?, 'h', 'team-server', 'price_x', 1, ?, 'c8a2mw', 'u-1', 'Arc')"
        )
        .bind(ORDER, origin),
      db
        .prepare(
          "INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin, account_id, created_by, agent_name) VALUES (?, 'h', 'personal', 'price_x', 1, ?, 'c8a2mw', 'u-1', 'Arc')"
        )
        .bind(OTHER, origin),
    ])
    credits.clear()
  })

  it('adds one credit of the plan allowance for the paid period, for AI use only, before top-ups', async () => {
    expect((await paid('evt_month_1', 'in_month_1')).status).toBe(200)
    expect([...credits.keys()]).toEqual(['allowance-in_month_1'])
    const credit = credits.get('allowance-in_month_1')!.add_credits[0]
    expect(credit).toMatchObject({
      product_id: ALLOW,
      priority: 1,
      applicable_product_ids: [AI],
    })
    expect(credit.access_schedule).toEqual({
      credit_type_id: AUD,
      schedule_items: [
        {
          amount: 2010,
          starting_at: '2026-11-16T06:00:00.000Z',
          ending_before: '2026-12-16T06:00:00.000Z',
        },
      ],
    })
  })

  it('adds nothing more for a repeat of the same invoice', async () => {
    expect((await paid('evt_month_1b', 'in_month_1')).status).toBe(200)
    expect(credits.size).toBe(1)
  })

  it('fails the webhook while Metronome is down, so Stripe sends it again', async () => {
    metronomeDown = true
    expect((await paid('evt_month_2', 'in_month_2')).status).toBe(503)
    metronomeDown = false
    expect(credits.size).toBe(1)
    expect((await paid('evt_month_2', 'in_month_2')).status).toBe(200)
    expect(credits.has('allowance-in_month_2')).toBe(true)
  })

  it('adds no allowance for a plan with none in the catalogue', async () => {
    expect((await paid('evt_other_1', 'in_other_1', OTHER)).status).toBe(200)
    expect(credits.has('allowance-in_other_1')).toBe(false)
  })
})

describe('credits mode', () => {
  const gst = JSON.stringify({ exclusive: 'txr_ex', inclusive: 'txr_inc' })
  it('runs the sandbox only on a test key', () => {
    expect(
      creditsMode({ CREDITS_MODE: 'sandbox', STRIPE_SECRET_KEY: 'rk_test_x' })
    ).toBe(false)
    expect(
      creditsMode({ CREDITS_MODE: 'sandbox', STRIPE_SECRET_KEY: 'rk_live_x' })
    ).toBeNull()
  })
  it('runs live only on a restricted live key with the GST tax rates', () => {
    expect(
      creditsMode({
        CREDITS_MODE: 'live',
        STRIPE_SECRET_KEY: 'rk_live_x',
        GST_TAX_RATES: gst,
      })
    ).toBe(true)
    for (const env of [
      { CREDITS_MODE: 'live', STRIPE_SECRET_KEY: 'rk_live_x' },
      {
        CREDITS_MODE: 'live',
        STRIPE_SECRET_KEY: 'sk_live_x',
        GST_TAX_RATES: gst,
      },
      {
        CREDITS_MODE: 'live',
        STRIPE_SECRET_KEY: 'rk_test_x',
        GST_TAX_RATES: gst,
      },
      { CREDITS_MODE: 'other', STRIPE_SECRET_KEY: 'rk_test_x' },
    ])
      expect(creditsMode(env)).toBeNull()
  })
})

describe('shared prepaid contracts', () => {
  const account = 'c00007'
  const customer = '55555555-5555-4555-8555-555555555555'
  const contract = '66666666-6666-4666-8666-666666666666'
  const product = '77777777-7777-4777-8777-777777777777'
  const legacy = {
    rate_card_id: RATE_CARD,
    credit_product_id: PRODUCT,
    credit_type_id: AUD,
  }
  const mc = { ...legacy, usage_product_id: product }
  const now = Date.parse('2026-11-15T13:03:00Z')
  const starting_at = '2026-11-15T13:00:00.000Z'
  const terms = {
    usage_filter: [],
    commits: [],
    scheduled_charges: [],
    transitions: [],
    id: contract,
    customer_id: customer,
    rate_card_id: RATE_CARD,
    starting_at,
    usage_statement_schedule: {
      frequency: 'MONTHLY',
      billing_anchor_date: '2026-11-01T00:00:00Z',
    },
  }
  const rate = {
    product_id: product,
    rate_card_id: RATE_CARD,
    starting_at,
    entitled: true,
    list_rate: {
      price: 1,
      rate_type: 'FLAT',
      credit_type: { id: AUD, name: 'AUD' },
    },
  }
  const alias = { id: customer, ingest_aliases: [account] }
  const provider = (...pages: unknown[]) => {
    const calls: unknown[] = []
    const request: Parameters<typeof ensureContract>[1] = async (
      method,
      path,
      body
    ) => {
      calls.push({ method, path, body })
      const data = pages.shift()
      if (!data) throw Error('Unexpected request')
      return { status: data === 'conflict' ? 409 : 200, data }
    }
    return { calls, request }
  }
  const reset = async () => {
    await db
      .prepare('DELETE FROM credit_accounts WHERE account_id = ?')
      .bind(account)
      .run()
  }
  const pin = { accountId: account, customer, contract }
  const readLink = () =>
    db
      .prepare('SELECT * FROM credit_accounts WHERE account_id = ?')
      .bind(account)
      .first()
  it('links only an explicitly approved existing manual account and is repeatable', async () => {
    await reset()
    for (let n = 0; n < 2; n++) {
      const p = provider(
        { data: [alias], next_page: null },
        { data: [terms] },
        { data: [rate] }
      )
      await expect(
        linkExistingContract(db, p.request, mc, pin, now)
      ).resolves.toEqual({ customer, contract })
      expect(p.calls.map((call) => (call as { path: string }).path)).toEqual([
        '/v1/customers?ingest_alias=' + account,
        '/v2/contracts/list',
        '/v1/contracts/getContractRateSchedule',
      ])
    }
  })
  it('never creates or partially links on failed manual verification', async () => {
    await reset()
    const first = { data: [alias], next_page: null }
    for (const pages of [
      [{ data: [alias] }],
      [{ data: [], next_page: null }],
      [{ data: [{ ...alias, id: PRODUCT }], next_page: null }],
      [first, { data: [] }],
      [first, { data: [{ ...terms, id: PRODUCT }] }],
      ...[
        { hierarchy_configuration: {} },
        { discounts: [{}] },
        {
          usage_statement_schedule: {
            ...terms.usage_statement_schedule,
            minimum_config: {},
          },
        },
        { minimum_config: {} },
      ].map((change) => [first, { data: [{ ...terms, ...change }] }]),
      ...[
        { minimum_config: {} },
        { billing_frequency: 'ANNUAL' },
        {
          list_rate: {
            ...rate.list_rate,
            pricing_group_values: { category: 'other' },
          },
        },
      ].map((change) => [
        first,
        { data: [terms] },
        { data: [{ ...rate, ...change }] },
      ]),
    ]) {
      const p = provider(...pages)
      await expect(
        linkExistingContract(db, p.request, mc, pin, now)
      ).rejects.toThrow()
      expect(JSON.stringify(p.calls)).not.toContain('/create')
      expect(p.calls).toHaveLength(pages.length)
      expect(await readLink()).toBeNull()
    }
  })
  it('rejects normalized reverse collisions without saving the link', async () => {
    await reset()
    const other = 'c00009'
    for (const ids of [
      [' ' + customer + ' ', 'other'],
      ['other', ' ' + contract + ' '],
    ]) {
      await db
        .prepare('INSERT INTO credit_accounts VALUES(?,?,?)')
        .bind(other, ...ids)
        .run()
      try {
        const p = provider(
          { data: [alias], next_page: null },
          { data: [terms] },
          { data: [rate] }
        )
        await expect(
          linkExistingContract(db, p.request, mc, pin, now)
        ).rejects.toThrow()
        expect(await readLink()).toBeNull()
      } finally {
        await db
          .prepare('DELETE FROM credit_accounts WHERE account_id = ?')
          .bind(other)
          .run()
      }
    }
  })
  it('adopts and revalidates the one manual contract without another creation', async () => {
    await reset()
    const p = provider(
      { data: [alias], next_page: null },
      { data: [terms] },
      { data: [rate] },
      { data: [alias], next_page: null },
      { data: [terms] },
      { data: [{ ...rate, entitled: false }] }
    )
    await expect(
      ensureContract(db, p.request, mc, account, now)
    ).resolves.toEqual({ customer, contract })
    await expect(
      ensureContract(db, p.request, mc, account, now)
    ).rejects.toThrow()
    expect(p.calls).toHaveLength(6)
    expect(JSON.stringify(p.calls)).not.toContain('/create')
  })
  it.each([false, true])(
    'creates monthly usage only, verifies effective entitlement (conflict %s)',
    async (conflict) => {
      await reset()
      const p = provider(
        { data: [], next_page: null },
        { data: { id: customer } },
        { data: [] },
        conflict ? 'conflict' : { data: { id: contract } },
        { data: [terms] },
        { data: [rate] }
      )
      await expect(
        ensureContract(db, p.request, mc, account, now)
      ).resolves.toEqual({ customer, contract })
      expect(p.calls[3]).toEqual({
        method: 'POST',
        path: '/v1/contracts/create',
        body: {
          customer_id: customer,
          rate_card_id: RATE_CARD,
          starting_at,
          uniqueness_key: 'credits-' + account,
          usage_statement_schedule: {
            frequency: 'MONTHLY',
            day: 'FIRST_OF_MONTH',
          },
          overrides: [{ product_id: product, starting_at, entitled: true }],
        },
      })
    }
  )
  it('blocks ambiguous aliases and contract history even in legacy mode', async () => {
    for (const cfg of [legacy, mc]) {
      for (const page of [
        {},
        { data: [], next_page: 'more' },
        { data: [terms], cursor: 'more' },
        { data: [terms, terms] },
        {
          data: [
            { ...terms, commits: [{ type: 'PREPAID', invoice_schedule: {} }] },
            {
              ...terms,
              commits: [
                {
                  type: 'PREPAID',
                  invoice_schedule: {
                    do_not_invoice: false,
                    schedule_items: [{ amount: 1 }],
                  },
                },
              ],
            },
          ],
        },
        { data: [{ ...terms, usage_filter: [{ group_key: 'service' }] }] },
        { data: [{ ...terms, rate_card_id: PRODUCT }] },
        { data: [{ ...terms, ending_before: starting_at }] },
        {
          data: [
            {
              ...terms,
              customer_billing_provider_configuration: {
                billing_provider: 'stripe',
              },
            },
          ],
        },
      ]) {
        await reset()
        const p = provider({ data: [alias], next_page: null }, page)
        await expect(
          ensureContract(db, p.request, cfg, account, now)
        ).rejects.toThrow()
        expect(p.calls).toHaveLength(2)
      }
      await reset()
      const p = provider({ data: [alias, alias], next_page: null })
      await expect(
        ensureContract(db, p.request, cfg, account, now)
      ).rejects.toThrow()
      expect(p.calls).toHaveLength(1)
    }
  })
  it('refuses off-cycle billing and invalid or ambiguous rates', async () => {
    await reset()
    const period = provider(
      { data: [alias], next_page: null },
      {
        data: [
          {
            ...terms,
            usage_statement_schedule: {
              ...terms.usage_statement_schedule,
              frequency: 'ANNUAL',
            },
          },
        ],
      }
    )
    await expect(
      ensureContract(db, period.request, mc, account, now)
    ).rejects.toThrow()
    expect(period.calls).toHaveLength(2)
    for (const rates of [
      [rate, rate],
      [
        {
          ...rate,
          override_rate: {
            ...rate.list_rate,
            credit_type: { id: AUD, name: 'USD' },
          },
        },
      ],
      [{ ...rate, override_rate: { ...rate.list_rate, minimum_config: {} } }],
      [{ ...rate, entitled: false }],
    ]) {
      const p = provider(
        { data: [alias], next_page: null },
        { data: [terms] },
        { data: rates }
      )
      await expect(
        ensureContract(db, p.request, mc, account, now)
      ).rejects.toThrow()
      expect(p.calls).toHaveLength(3)
    }
    const saved = await db
      .prepare(
        'SELECT metronome_contract_id FROM credit_accounts WHERE account_id = ?'
      )
      .bind(account)
      .first('metronome_contract_id')
    expect(saved).toBeNull()
  })
})

it('quotes live purchases from the configured AUD product and rejects obsolete pack prices', async () => {
  const env = {
    ...options.workers[0].bindings,
    CHECKOUT_DB: db,
    STRIPE_SECRET_KEY: 'rk_live_synthetic',
    CREDITS_MODE: 'live',
    STRIPE_TAX: 'automatic',
  } as unknown as CreditsEnv
  const input = { accountId: 'c7k2mq', uid: 'u-1', sku: 'credit-v0-2000' }
  const sessions: URLSearchParams[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    if (path === '/v1/tax/registrations')
      return Response.json({ data: [{ country: 'AU' }] })
    if (path === '/v1/prices/price_pack50')
      return Response.json({
        id: 'price_pack50',
        active: true,
        type: 'one_time',
        currency: 'aud',
        livemode: true,
        unit_amount: 5000,
        tax_behavior: 'inclusive',
        product: 'prod_credit',
      })
    if (path === '/v1/checkout/sessions') {
      sessions.push(new URLSearchParams(String(init.body)))
      return Response.json({
        id: 'cs_live_mock',
        url: 'https://checkout.stripe.com/test',
        livemode: true,
      })
    }
    throw Error('Unexpected provider request')
  })
  try {
    expect(salePacks(env).map((p) => p.sku)).toEqual(['credit-v0-5000'])
    for (const sku of ['credits-50', 'credit-v0-499'])
      await expect(createTopUp(env, { ...input, sku })).rejects.toMatchObject({
        status: 400,
      })
    await expect(
      createTopUp({ ...env, STRIPE_TAX: undefined }, input)
    ).rejects.toMatchObject({ status: 503 })
    const result = await createTopUp(env, input)
    expect(sessions).toHaveLength(1)
    expect(sessions[0].get('line_items[0][price_data][unit_amount]')).toBe(
      '2000'
    )
    expect(sessions[0].get('line_items[1][price_data][unit_amount]')).toBe(
      '600'
    )
    expect(sessions[0].get('automatic_tax[enabled]')).toBe('true')
    expect(
      await db
        .prepare(
          'SELECT price_cents,commit_cents FROM credit_topups WHERE id=?'
        )
        .bind(result.topup_id)
        .first()
    ).toEqual({ price_cents: 2600, commit_cents: 2000 })
  } finally {
    vi.unstubAllGlobals()
  }
})
