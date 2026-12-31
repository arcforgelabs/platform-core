import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import Stripe from 'stripe'
import { expect, it, vi } from 'vitest'
import { handleCheckout } from '../checkout'
import { consoleData } from '../data'
import { installation } from '../installation'
import { ordersFrom } from '../routes/accounts'
import { handleRunner } from '../runner'
import { beginPayg } from './payg-sandbox'

it('admits one Owner payment and reconciles a lost Metronome edit without double credit', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'proof',
          modules: true,
          script: 'export default {fetch(){return new Response("")}}',
          d1Databases: { DB: 'proof', Orders: 'orders' },
        },
      ],
    })
  )
  try {
    const db = (await mf.getD1Database(
      'DB',
      'proof'
    )) as unknown as D1Database & {
      alterTestSchema?: (sql: string) => Promise<unknown>
    }
    const sql = (file: string) =>
      readFileSync(import.meta.dirname + '/' + file, 'utf8').replace(
        /^--.*$/gm,
        ''
      )
    const index = sql('credit-sandbox.sql')
    if (db.alterTestSchema)
      await db.alterTestSchema(
        index.replace(' credit_topups', ' console.credit_topups')
      )
    else
      await db.batch(
        (sql('../migrations/0004_credit_topups.sql') + index)
          .split(';')
          .filter((x) => x.trim())
          .map((s) => db.prepare(s))
      )
    const start = Math.floor(Date.now() / 1000) * 1000
    const commit = '88888888-8888-4888-8888-888888888888'
    const b = {
      trialStore: consoleData({ CHECKOUT_DB: db })!.system(),
      account: installation.trialAccount,
      uid: '33333333-3333-4333-8333-333333333333',
      origin: 'https://platform.arcforge.au',
      stripeAccount: 'acct_test',
      stripeKey: 'rk_test_' + 'x'.repeat(32),
      signingSecret: 'whsec_' + 'w'.repeat(32),
      metronomeSandboxKey: 'synthetic',
      price: 'price_test',
      usageProduct: '77777777-7777-4777-8777-777777777777',
      order: 'a4123123-1234-4321-9321-100000000000',
      start,
      expires: start + 3300000,
    }
    const store = (await mf.getD1Database(
      'Orders',
      'proof'
    )) as unknown as typeof db
    if (!store.alterTestSchema)
      for (const file of [
        '0001_checkout',
        '0002_order_account',
        '0008_embedded_checkout',
        '0005_order_runner',
      ]) {
        await store.batch(
          sql('../migrations/' + file + '.sql')
            .split(/;(?!\s*END;)/)
            .filter((s) => s.trim())
            .map((s) => store.prepare(s))
        )
      }
    const env = {
      CHECKOUT_DB: store,
      CHECKOUT_ORIGIN: b.origin,
      PAYG_TEST_DB: db,
      PAYG_TEST_STRIPE: b.stripeKey,
      PAYG_TEST_SIGNATURE: b.signingSecret,
      PAYG_TEST_METER: b.metronomeSandboxKey,
      PAYG_TEST_SETTINGS: JSON.stringify({
        account: b.account,
        uid: b.uid,
        order: b.order,
        candidate: 'a'.repeat(40),
        stripeAccount: b.stripeAccount,
        usageProduct: b.usageProduct,
        price: b.price,
        start: b.start,
        expires: b.expires,
        hourlyE8: 10000000,
        holdE8: 20000000,
      }),
    }
    for (const bad of [
      { PAYG_TEST_SETTINGS: undefined },
      { PAYG_TEST_DB: store },
      { CONSOLE_WRITE_FREEZE: 'true' },
      { SANDBOX_ORDER: 'other' },
      { PAYG_TEST_STRIPE: 'rk_live_wrong' },
      { PAYG_TEST_METER: undefined },
      { STRIPE_WEBHOOK_SECRET: b.signingSecret },
      { PAYG_TEST_SETTINGS: '{}' },
      {
        PAYG_TEST_SETTINGS: JSON.stringify({
          ...JSON.parse(env.PAYG_TEST_SETTINGS),
          expires: b.expires + 1,
        }),
      },
    ]) {
      expect(ordersFrom({ ...env, ...bad }).prepaid).toBeUndefined()
    }
    expect(
      ordersFrom({ PAYG_TEST_SIGNATURE: b.signingSecret }).prepaidOnly
    ).toBe(installation.trialAccount)
    expect(ordersFrom({}).prepaidOnly).toBeUndefined()
    const bridge = ordersFrom(env).prepaid!
    const funding = (id = b.order, method = 'GET', client = 'runner') =>
      handleRunner(
        new Request(b.origin + '/api/runner/orders/' + id + '/funding', {
          method,
        }),
        {
          ...env,
          ACCESS_TEAM_DOMAIN: 'team.example',
          RUNNER_CLIENT_ID: client,
          RUNNER_ACCESS_AUD: 'test',
        },
        { verify: async () => {} }
      )
    expect((await funding()).status).toBe(404)
    expect((await bridge.status(b)).state).toBe('offer')
    await expect(
      bridge.start({ ...b, uid: 'other' }, b.order, 'Beacon')
    ).rejects.toThrow()
    await expect(bridge.start(b, 'wrong', 'Beacon')).rejects.toThrow()
    const metadata = { topup_id: b.order, account_id: b.account }
    const hint = {
      id: 'cs_test_one',
      mode: 'payment',
      object: 'checkout.session',
      livemode: false,
      metadata,
      client_reference_id: b.order,
    }
    const charge = {
      id: 'ch_test',
      payment_intent: 'pi_test',
      livemode: false,
      paid: true,
      captured: true,
      amount_captured: 2000,
      currency: 'aud',
      refunded: false,
      amount_refunded: 0,
      disputed: false,
    }
    const session = {
      ...hint,
      url: 'https://checkout.stripe.com/test',
      status: 'complete',
      payment_status: 'paid',
      currency: 'aud',
      amount_total: 2000,
      amount_subtotal: 2000,
      automatic_tax: { enabled: true, status: 'complete' },
      total_details: {
        amount_tax: 182,
        amount_discount: 0,
        amount_shipping: 0,
      },
      line_items: {
        has_more: false,
        data: [
          {
            quantity: 1,
            amount_total: 2000,
            amount_tax: 182,
            price: {
              id: b.price,
              tax_behavior: 'inclusive',
              unit_amount: 2000,
              currency: 'aud',
            },
          },
        ],
      },
      payment_intent: {
        metadata,
        id: 'pi_test',
        status: 'succeeded',
        livemode: false,
        amount_received: 2000,
        currency: 'aud',
        latest_charge: charge,
      },
    }
    const customer = '55555555-5555-4555-8555-555555555555'
    const contract = '66666666-6666-4666-8666-666666666666'
    const rate_card_id = installation.sandboxRateCard
    let created = false,
      entitled = false
    const starting_at = '2026-01-01T00:00:00Z'
    let starts = 0,
      edits = 0
    const keys = new Set<string>()
    vi.stubGlobal(
      'fetch',
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(
          typeof url === 'string' || url instanceof URL ? url : url.url
        ).pathname
        switch (path) {
          case '/v1/account':
            return Response.json({ id: b.stripeAccount })
          case '/v1/contract-pricing/rate-cards/get':
            return Response.json({
              data: { id: installation.sandboxRateCard },
            })
          case '/v1/prices/price_test':
            return Response.json({
              ...session.line_items.data[0].price,
              type: 'one_time',
              livemode: false,
              active: true,
            })
          case '/v1/customers':
            return Response.json({
              data:
                init?.method === 'POST'
                  ? { id: customer }
                  : created
                    ? [{ id: customer, ingest_aliases: [b.account] }]
                    : [],
              next_page: null,
            })
          case '/v1/checkout/sessions': {
            const f = new URLSearchParams(String(init?.body))
            expect(f.get('mode')).toBe('payment')
            for (const key of ['success_url', 'cancel_url'])
              expect(f.get(key)).toBe(
                b.origin + '/create-agent?account=' + b.account
              )
            expect(f.get('line_items[0][price]')).toBe(b.price)
            expect(f.get('allowed_payment_method_types[0]')).toBe('card')
            expect(f.get('expires_at')).toBe(
              String(Math.floor(b.expires / 1000) - 900)
            )
            expect(new Headers(init?.headers).get('idempotency-key')).toBe(
              'payg-' + b.order
            )
            if (++starts === 1) throw Error('Lost Checkout response')
            return Response.json({
              ...hint,
              url: 'https://checkout.stripe.com/test',
            })
          }
          case '/v1/checkout/sessions/cs_test_one':
            return Response.json(session)
          case '/v2/contracts/list':
            return Response.json({
              data: created
                ? [
                    {
                      id: contract,
                      customer_id: customer,
                      commits: [],
                      transitions: [],
                      scheduled_charges: [],
                      rate_card_id,
                      starting_at,
                      usage_filter: [],
                      usage_statement_schedule: {
                        frequency: 'MONTHLY',
                        billing_anchor_date: starting_at,
                      },
                    },
                  ]
                : [],
            })
          case '/v1/contracts/create':
            expect(JSON.parse(String(init?.body)).overrides).toEqual([
              {
                product_id: b.usageProduct,
                entitled: true,
                starting_at: expect.any(String),
              },
            ])
            created = true
            return Response.json({ data: { id: contract } })
          case '/v1/contracts/getContractRateSchedule':
            return Response.json({
              data: [
                {
                  product_id: b.usageProduct,
                  rate_card_id,
                  starting_at,
                  entitled,
                  list_rate: {
                    price: 1,
                    rate_type: 'FLAT',
                    credit_type: {
                      id: installation.sandboxCreditType,
                      name: 'AUD',
                    },
                  },
                },
              ],
            })
          case '/v2/contracts/edit': {
            const edit = JSON.parse(String(init?.body))
            expect(
              edit.add_commits[0].access_schedule.schedule_items[0].amount
            ).toBe(18.18)
            expect(edit.add_commits[0].invoice_schedule).toBeUndefined()
            keys.add(edit.uniqueness_key)
            if (++edits === 1) throw Error('Lost reply')
            return Response.json({}, { status: 409 })
          }
          case '/v2/contracts/get':
            return Response.json({
              data: { commits: [{ name: 'Top-up ' + b.order, id: commit }] },
            })
          default:
            throw Error(path)
        }
      }
    )
    await expect(beginPayg(b, { ...b, uid: 'other' })).rejects.toThrow()
    await expect(
      beginPayg({ ...b, expires: Date.now() - 1 }, b)
    ).rejects.toThrow()
    await expect(
      beginPayg({ ...b, stripeKey: 'sk_live_synthetic' }, b)
    ).rejects.toThrow()
    await expect(bridge.start(b, b.order, 'Beacon')).rejects.toThrow()
    expect((await bridge.status(b)).state).toBe('recover')
    await expect(bridge.start(b, b.order, 'Changed')).rejects.toThrow()
    await expect(
      beginPayg({ ...b, expires: b.expires + 1 }, b)
    ).rejects.toThrow()
    expect((await bridge.start(b, b.order, 'Beacon')).url).toBe(
      'https://checkout.stripe.com/test'
    )
    await expect(beginPayg(b, b)).rejects.toThrow()
    session.status = 'open'
    session.payment_status = 'unpaid'
    expect((await bridge.status(b)).state).toBe('resume')
    expect((await bridge.start(b, b.order, 'Beacon')).url).toBe(
      'https://checkout.stripe.com/test'
    )
    session.status = 'complete'
    session.payment_status = 'paid'
    expect(starts).toBe(2)
    async function send(secret = b.signingSecret, livemode = false) {
      const payload = JSON.stringify({
        id: 'evt_test',
        object: 'event',
        type: 'checkout.session.completed',
        livemode,
        data: { object: hint },
      })
      const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
        secret,
        payload,
      })
      return (
        await handleCheckout(
          new Request(b.origin + '/webhooks/stripe/payg', {
            method: 'POST',
            headers: { 'stripe-signature': signature },
            body: payload,
          }),
          env
        )
      ).status
    }
    const pinned = env.PAYG_TEST_SETTINGS
    env.PAYG_TEST_SETTINGS = pinned.replace('a'.repeat(40), 'b'.repeat(40))
    expect(await send('wrong')).toBe(400)
    expect(await send()).toBe(503)
    env.PAYG_TEST_SETTINGS = pinned
    expect(await send('wrong')).toBe(400)
    expect(await send(b.signingSecret, true)).toBe(400)
    session.payment_status = 'unpaid'
    expect(await send()).toBe(503)
    session.payment_status = 'paid'
    charge.amount_refunded = 1
    expect(await send()).toBe(503)
    charge.amount_refunded = 0
    charge.disputed = true
    expect(await send()).toBe(503)
    charge.disputed = false
    session.line_items.data[0].price.id = 'price_wrong'
    expect(await send()).toBe(503)
    session.line_items.data[0].price.id = b.price
    expect(edits).toBe(0)
    expect(await send()).toBe(503)
    expect(created).toBe(true)
    expect(edits).toBe(0)
    entitled = true
    expect(await send()).toBe(503)
    expect(edits).toBe(1)
    expect((await bridge.status(b)).state).toBe('pending')
    expect(await send()).toBe(204)
    expect(await send()).toBe(204)
    expect(edits).toBe(2)
    const refs = await funding()
    expect(refs.status).toBe(200)
    expect(refs.headers.get('cache-control')).toContain('no-store')
    const references = await refs.json()
    expect(references).toEqual({
      session_id: hint.id,
      account_id: b.account,
      created_by: b.uid,
      price_id: b.price,
      commit_id: commit,
      failed_at: null,
      paid_at: expect.any(Number),
      usage_product: b.usageProduct,
      id: b.order,
      customer_id: customer,
      contract_id: contract,
      commit_cents: 1818,
      candidate: 'a'.repeat(40),
      hold_e8: 20000000,
      hourly_e8: 10000000,
      expires_ms: b.expires,
    })
    expect((await funding(b.uid)).status).toBe(404)
    expect((await funding(b.order, 'POST')).status).toBe(405)
    expect((await funding(b.order, 'GET', '')).status).toBe(404)
    expect(await bridge.status(b)).toMatchObject({
      state: 'building',
      creditedCents: 1818,
      name: 'Beacon',
    })
    expect(
      await store
        .prepare(
          'SELECT count(*) AS n FROM checkout_orders WHERE paid_at IS NOT NULL'
        )
        .first()
    ).toEqual({ n: 1 })
    expect([...keys]).toEqual(['topup-' + b.order])
    expect(
      await db
        .prepare('SELECT commit_id,commit_cents FROM credit_topups')
        .first()
    ).toEqual({ commit_id: commit, commit_cents: 1818 })
  } finally {
    vi.unstubAllGlobals()
    await mf.dispose()
  }
}, 60000)
