import {
  Miniflare,
  convertV4MiniflareOptions,
  type LegacyWorkerOptions,
  type Request as RuntimeRequest,
  Response as RuntimeResponse,
} from 'miniflare'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  Rejection,
  accountProducts,
  createAccountOrder,
  orderEnv,
  handleCheckout,
  gstRates,
  openAccount,
  type CheckoutEnv,
} from './checkout'
import { installation } from './installation'

const origin = 'https://console.example'
const secret = 'whsec_synthetic'
const received: unknown[] = []
const sentry: string[] = []
let mf: Miniflare
let reconfigure: (
  override: Partial<
    Pick<LegacyWorkerOptions, 'bindings' | 'ratelimits' | 'queueProducers'>
  >
) => Promise<void>
let db: Awaited<ReturnType<Miniflare['getD1Database']>>
let orderId = ''
let cookie = ''
let human = true
let livePrice = false
let activePrice = true
let priceType = 'recurring'
let stripeRequests = 0
let providerState = 'pending'
let loseCreateResponse = true
const providerSessions = new Map<string, string>()
const keys: string[] = []
let params: URLSearchParams
const headers = {
  origin,
  'CF-Connecting-IP': '192.0.2.1',
  'content-type': 'application/json',
}
const post = (path: string, body: unknown, extra = {}) =>
  mf.dispatchFetch(origin + path, {
    method: 'POST',
    headers: { ...headers, ...extra },
    body: JSON.stringify(body),
  })
const getStatus = (extra = {}) =>
  mf.dispatchFetch(origin + '/checkout/status?session_id=forged&success=true', {
    headers: { ...headers, cookie, ...extra },
  })
async function event(
  id: string,
  type = 'checkout.session.completed',
  live = false
) {
  const payload = JSON.stringify(
    {
      id,
      object: 'event',
      type,
      livemode: live,
      data: {
        object: {
          id: 'cs_synthetic',
          mode: 'subscription',
          livemode: live,
          metadata: { order_id: orderId },
          subscription: 'sub_synthetic',
        },
      },
    },
    null,
    2
  )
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
  const dir = mkdtempSync(resolve(tmpdir(), 'checkout-proof-'))
  const config = resolve(dir, 'wrangler.json')
  writeFileSync(
    config,
    JSON.stringify({
      name: 'checkout-proof',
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
  // tofu/console uploads only index.js: the bundle must be one module.
  expect(
    readdirSync(dir).filter(
      (f) =>
        !/^(index\.js(\.map)?|README\.md|wrangler\.json|\.wrangler)$/.test(f)
    )
  ).toEqual([])
  const options: { workers: LegacyWorkerOptions[] } = {
    workers: [
      {
        name: 'checkout',
        modules: true,
        scriptPath: resolve(dir, 'index.js'),
        modulesRoot: dir,
        compatibilityDate: '2026-10-01',
        d1Databases: { CHECKOUT_DB: 'orders' },
        kvNamespaces: ['CLAWS'],
        ratelimits: {
          CHECKOUT_LIMITER: {
            namespace_id: '1',
            simple: { limit: 100, period: 60 },
          },
        },
        queueProducers: { PROVISIONING_QUEUE: 'provisioning' },
        serviceBindings: { ASSETS: () => new RuntimeResponse('asset') },
        bindings: {
          CHECKOUT_ORIGIN: origin,
          STRIPE_SECRET_KEY: 'sk_test_synthetic',
          STRIPE_WEBHOOK_SECRET: secret,
          TURNSTILE_SECRET_KEY: 'synthetic',
          SENTRY_DSN: 'https://abc123@o1.ingest.sentry.test/4512',
          CHECKOUT_CATALOGUE: JSON.stringify([
            {
              sku: 'synthetic',
              label: 'Synthetic test subscription',
              price_id: 'price_synthetic',
            },
          ]),
        },
        outboundService: async (request: RuntimeRequest) => {
          const url = new URL(request.url)
          if (url.hostname === 'challenges.cloudflare.com')
            return RuntimeResponse.json({
              success: human,
              hostname: 'console.example',
              action: 'checkout',
            })
          if (url.hostname === 'o1.ingest.sentry.test') {
            sentry.push(await request.text())
            return new RuntimeResponse(null, { status: 200 })
          }
          if (url.hostname !== 'api.stripe.com')
            throw new Error('Unexpected external network: ' + url.hostname)
          stripeRequests++
          if (url.pathname === '/v1/prices/price_synthetic')
            return RuntimeResponse.json({
              id: 'price_synthetic',
              active: activePrice,
              livemode: livePrice,
              type: priceType,
            })
          if (
            url.pathname === '/v1/checkout/sessions' &&
            request.method === 'POST'
          ) {
            // Assert durable intent through actual D1 before accepting the effect.
            const row = await db
              .prepare('SELECT id FROM checkout_orders WHERE id = ?')
              .bind(orderId)
              .first()
            expect(row?.id).toBe(orderId)
            const key = request.headers.get('idempotency-key')!
            keys.push(key)
            const body = await request.text()
            const previous = providerSessions.get(key)
            if (previous !== undefined) expect(body).toBe(previous)
            else providerSessions.set(key, body)
            params = new URLSearchParams(body)
            if (loseCreateResponse) {
              loseCreateResponse = false
              return RuntimeResponse.json(
                {
                  error: {
                    type: 'api_error',
                    message: 'Synthetic lost response',
                  },
                },
                { status: 503 }
              )
            }
            return RuntimeResponse.json({
              id: 'cs_synthetic',
              livemode: false,
              metadata: { order_id: orderId },
              url: 'https://checkout.stripe.com/c/pay/synthetic',
            })
          }
          if (url.pathname === '/v1/checkout/sessions/cs_synthetic')
            return RuntimeResponse.json({
              id: 'cs_synthetic',
              livemode: false,
              metadata: { order_id: orderId },
              status: 'complete',
              subscription: 'sub_synthetic',
              line_items: {
                data: [{ price: { id: 'price_synthetic' }, quantity: 1 }],
              },
              url: 'https://checkout.stripe.com/c/pay/synthetic',
            })
          if (url.pathname === '/v1/subscriptions/sub_synthetic')
            return RuntimeResponse.json({
              id: 'sub_synthetic',
              livemode: false,
              metadata: { order_id: orderId },
              status:
                providerState === 'confirmed'
                  ? 'active'
                  : providerState === 'failure'
                    ? 'incomplete'
                    : 'incomplete',
              items: {
                data: [{ price: { id: 'price_synthetic' }, quantity: 1 }],
              },
              latest_invoice: {
                id: 'in_synthetic',
                livemode: false,
                status: providerState === 'confirmed' ? 'paid' : 'open',
              },
            })
          if (url.pathname === '/v1/invoice_payments')
            return RuntimeResponse.json({
              data: [
                {
                  is_default: true,
                  livemode: false,
                  status: 'open',
                  payment: {
                    payment_intent: {
                      livemode: false,
                      status:
                        providerState === 'failure'
                          ? 'requires_payment_method'
                          : 'processing',
                      last_payment_error:
                        providerState === 'failure'
                          ? { message: 'Synthetic payment failure' }
                          : null,
                    },
                  },
                },
              ],
            })
          throw new Error('Unexpected Stripe request: ' + request.url)
        },
      },
      {
        name: 'backend-receipt-fixture',
        modules: true,
        compatibilityDate: '2026-10-01',
        script:
          'export default { async queue(batch, env) { for (const message of batch.messages) await env.RECEIPTS.fetch("https://receipt.example", {method:"POST", body:JSON.stringify(message.body)}); } }',
        queueConsumers: {
          provisioning: { maxBatchSize: 1, maxBatchTimeout: 0 },
        },
        serviceBindings: {
          RECEIPTS: async (request: RuntimeRequest) => {
            received.push(await request.json())
            return new RuntimeResponse('ok')
          },
        },
      },
    ],
  }
  mf = new Miniflare(convertV4MiniflareOptions(options))
  reconfigure = (override) =>
    mf.setOptions(
      convertV4MiniflareOptions({
        ...options,
        workers: [{ ...options.workers[0], ...override }, options.workers[1]],
      })
    )
  db = await mf.getD1Database('CHECKOUT_DB', 'checkout')
  for (const file of [
    '0001_checkout.sql',
    '0002_order_account.sql',
    '0008_embedded_checkout.sql',
    '0003_account_audit.sql',
    '0009_cancel_feedback.sql',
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

describe.sequential(
  'public checkout real Worker + D1 + Stripe wire boundary',
  () => {
    it('preserves API authentication and rejects origin, forged authority and failed Turnstile before durable intent', async () => {
      expect((await mf.dispatchFetch(origin + '/api/me')).status).toBe(401)
      expect((await mf.dispatchFetch(origin + '/api/checkout')).status).toBe(
        401
      )
      expect(
        (
          await post(
            '/checkout/orders',
            { sku: 'synthetic', turnstile_token: 'token' },
            { origin: 'https://evil.example' }
          )
        ).status
      ).toBe(403)
      expect(
        (
          await post('/checkout/orders', {
            sku: 'synthetic',
            price_id: 'price_evil',
            tenant_id: 'other',
            turnstile_token: 'token',
          })
        ).status
      ).toBe(400)
      human = false
      expect(
        (
          await post('/checkout/orders', {
            sku: 'synthetic',
            turnstile_token: 'token',
          })
        ).status
      ).toBe(400)
      expect(
        await db.prepare('SELECT count(*) AS n FROM checkout_orders').first('n')
      ).toBe(0)
      human = true
    })
    it('admits only active recurring test prices before durable intent', async () => {
      for (const invalid of ['live', 'archived', 'one_time']) {
        livePrice = invalid === 'live'
        activePrice = invalid !== 'archived'
        priceType = invalid === 'one_time' ? 'one_time' : 'recurring'
        expect(
          (
            await post('/checkout/orders', {
              sku: 'synthetic',
              turnstile_token: 'token',
            })
          ).status
        ).toBe(503)
        expect(
          await db
            .prepare('SELECT count(*) AS n FROM checkout_orders')
            .first('n')
        ).toBe(0)
      }
      livePrice = false
      activePrice = true
      priceType = 'recurring'
    })
    it('recovers a created session after response loss and price archival with the original key', async () => {
      livePrice = false
      activePrice = true
      const order = await post('/checkout/orders', {
        sku: 'synthetic',
        turnstile_token: 'token',
      })
      expect(order.status).toBe(201)
      orderId = ((await order.json()) as { order_id: string }).order_id
      cookie = order.headers.get('set-cookie')!.split(';')[0]
      expect(order.headers.get('set-cookie')).toContain(
        'Secure; HttpOnly; SameSite=Strict'
      )
      const stored = await db
        .prepare('SELECT * FROM checkout_orders WHERE id = ?')
        .bind(orderId)
        .first()
      expect(stored?.capability_hash).not.toBe(cookie.split('.')[1])
      await db
        .prepare('UPDATE checkout_orders SET created_at = ? WHERE id = ?')
        .bind(Date.now() - 24 * 3600000, orderId)
        .run()
      expect((await post('/checkout/session', {}, { cookie })).status).toBe(409)
      expect(keys).toHaveLength(0)
      await db
        .prepare('UPDATE checkout_orders SET created_at = ? WHERE id = ?')
        .bind(Date.now(), orderId)
        .run()
      // Denied capabilities must not reach any Stripe endpoint, even on retry.
      const deny = async () => {
        const before = stripeRequests
        for (const deniedCookie of [
          '',
          cookie.slice(0, -1) + (cookie.endsWith('a') ? 'b' : 'a'),
        ]) {
          const response = await post(
            '/checkout/session',
            {},
            { cookie: deniedCookie }
          )
          expect(response.status).toBe(404)
          expect(await response.json()).toEqual({ error: 'Order not found' })
        }
        const savedHash = stored!.capability_hash
        await db
          .prepare(
            'UPDATE checkout_orders SET capability_hash = ? WHERE id = ?'
          )
          .bind('invalidated', orderId)
          .run()
        const invalidated = await post('/checkout/session', {}, { cookie })
        expect(invalidated.status).toBe(404)
        expect(await invalidated.json()).toEqual({ error: 'Order not found' })
        expect(stripeRequests).toBe(before)
        await db
          .prepare(
            'UPDATE checkout_orders SET capability_hash = ? WHERE id = ?'
          )
          .bind(savedHash, orderId)
          .run()
      }
      await deny()
      expect((await post('/checkout/session', {}, { cookie })).status).toBe(503)
      expect(providerSessions.size).toBe(1) // External creation succeeded; response was lost.
      expect(
        await db
          .prepare('SELECT session_id FROM checkout_orders WHERE id = ?')
          .bind(orderId)
          .first('session_id')
      ).toBeNull()
      activePrice = false
      await deny()
      const retry = await post('/checkout/session', {}, { cookie })
      expect(retry.status).toBe(200)
      expect(await retry.json()).toEqual({
        url: 'https://checkout.stripe.com/c/pay/synthetic',
      })
      expect(keys).toEqual(['checkout-v1-' + orderId, 'checkout-v1-' + orderId])
      expect(providerSessions.size).toBe(1)
      activePrice = true
      expect(params.get('line_items[0][price]')).toBe('price_synthetic')
      expect(params.get('subscription_data[metadata][order_id]')).toBe(orderId)
      // No person types a code: a discount comes only from a grant. No card
      // for a waived order.
      expect(params.get('allow_promotion_codes')).toBeNull()
      expect(params.get('discounts[0][coupon]')).toBeNull()
      expect(params.get('payment_method_collection')).toBe('if_required')
    })
    it('never trusts a success URL or event order; status needs capability and re-fetches current payment facts', async () => {
      expect((await getStatus({ cookie: '' })).status).toBe(404)
      expect(
        (
          await getStatus({
            cookie: cookie.slice(0, -1) + (cookie.endsWith('a') ? 'b' : 'a'),
          })
        ).status
      ).toBe(404)
      expect(await (await getStatus()).json()).toEqual({ status: 'pending' })
      providerState = 'confirmed'
      expect(await (await getStatus()).json()).toEqual({ status: 'confirmed' })
      providerState = 'failure'
      expect(await (await getStatus()).json()).toEqual({ status: 'failure' })
    })
    it('verifies raw bounded signatures and rejects live events without receipts', async () => {
      expect(
        (
          await mf.dispatchFetch(origin + '/webhooks/stripe', {
            method: 'POST',
            body: '{}',
          })
        ).status
      ).toBe(400)
      expect(
        (
          await mf.dispatchFetch(origin + '/webhooks/stripe', {
            method: 'POST',
            body: 'x'.repeat(262145),
          })
        ).status
      ).toBe(413)
      expect(
        (await event('evt_live', 'checkout.session.completed', true)).status
      ).toBe(400)
      expect(
        await db.prepare('SELECT count(*) AS n FROM stripe_events').first('n')
      ).toBe(0)
    })
    it('deduplicates receipt/outbox atomically and replays after send/ack loss through the single queue', async () => {
      // Force rollback of the second statement: a receipt alone must never survive.
      await db.exec(
        "CREATE TRIGGER reject_outbox BEFORE INSERT ON checkout_outbox BEGIN SELECT RAISE(ABORT, 'synthetic outage'); END;"
      )
      expect((await event('evt_atomic')).status).toBe(503)
      expect(
        await db.prepare('SELECT count(*) AS n FROM stripe_events').first('n')
      ).toBe(0)
      await db.exec('DROP TRIGGER reject_outbox;')
      await db.exec(
        "CREATE TRIGGER lose_ack BEFORE UPDATE ON checkout_outbox BEGIN SELECT RAISE(ABORT, 'synthetic ack loss'); END;"
      )
      expect(
        (await event('evt_async', 'checkout.session.async_payment_succeeded'))
          .status
      ).toBe(503)
      expect(
        await db.prepare('SELECT sent_at FROM checkout_outbox').first('sent_at')
      ).toBeNull()
      await db.exec('DROP TRIGGER lose_ack;')
      const replay = await (await mf.getWorker('checkout')).scheduled()
      expect(replay.outcome).toBe('ok')
      expect(
        await db.prepare('SELECT sent_at FROM checkout_outbox').first('sent_at')
      ).toBeTypeOf('number')
      const expected = {
        schema_version: 1,
        source: 'stripe',
        event_id: 'evt_async',
        subscription_id: 'sub_synthetic',
        order_id: orderId,
      }
      await expect.poll(() => received.length).toBe(2)
      expect(received).toEqual([expected, expected])
      expect(
        (await event('evt_async', 'checkout.session.async_payment_succeeded'))
          .status
      ).toBe(200)
      expect(
        await db.prepare('SELECT count(*) AS n FROM stripe_events').first('n')
      ).toBe(1)
      // A late completed/failed event does not overwrite current Stripe truth.
      expect(
        (await event('evt_older', 'checkout.session.async_payment_failed'))
          .status
      ).toBe(200)
      providerState = 'confirmed'
      expect(await (await getStatus()).json()).toEqual({ status: 'confirmed' })
    })
    it('marks the order paid on the first paid invoice, once', async () => {
      const paidAt = () =>
        db
          .prepare(
            'SELECT paid_at, account_id FROM checkout_orders WHERE id = ?'
          )
          .bind(orderId)
          .first<{ paid_at: number | null; account_id: string | null }>()
      // An anonymous /buy order belongs to no account.
      expect(await paidAt()).toEqual({ paid_at: null, account_id: null })
      const invoice = async (id: string) => {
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
                  metadata: { order_id: orderId },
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
      const notices = () =>
        sentry
          .map((e) => JSON.parse(e.trim().split('\n')[2]))
          .filter((e) => e.tags?.notice === 'purchase')
      expect(notices()).toEqual([])
      expect((await invoice('evt_paid_1')).status).toBe(200)
      const first = (await paidAt())!.paid_at
      expect(first).toBeTypeOf('number')
      expect((await invoice('evt_paid_2')).status).toBe(200)
      expect((await paidAt())!.paid_at).toBe(first)
      // The operator hears of the purchase once (Grafana "New purchase"), with
      // the plan and the mode only: no person, account or amount.
      expect(notices()).toEqual([
        {
          event_id: expect.stringMatching(/^[0-9a-f]{32}$/),
          timestamp: expect.any(Number),
          platform: 'javascript',
          level: 'info',
          logger: 'worker',
          environment: 'production',
          message: 'New purchase (test): synthetic',
          fingerprint: ['purchase', orderId],
          tags: {
            side: 'worker',
            notice: 'purchase',
            plan: 'synthetic',
            mode: 'test',
          },
        },
      ])
    })
    it('saves why the customer left with the receipt of the cancel event', async () => {
      const payload = JSON.stringify({
        id: 'evt_cancel',
        object: 'event',
        type: 'customer.subscription.deleted',
        livemode: false,
        created: 1794700000,
        data: {
          object: {
            id: 'sub_synthetic',
            object: 'subscription',
            livemode: false,
            metadata: { order_id: orderId },
            canceled_at: 1794700000,
            ended_at: 1794700000,
            cancellation_details: {
              feedback: 'switched_service',
              comment: 'Moved to another host',
              reason: 'cancellation_requested',
            },
          },
        },
      })
      const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
        payload,
        secret,
      })
      const res = await mf.dispatchFetch(origin + '/webhooks/stripe', {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body: payload,
      })
      expect(res.status).toBe(200)
      expect(
        await db
          .prepare(
            'SELECT order_id, feedback, comment, ended_at FROM cancel_feedback WHERE subscription_id = ?'
          )
          .bind('sub_synthetic')
          .first()
      ).toEqual({
        order_id: orderId,
        feedback: 'switched_service',
        comment: 'Moved to another host',
        ended_at: 1794700000000,
      })
    })
    it('makes the account of a first box when it is paid, once, and fails closed without Keycloak', async () => {
      const first = crypto.randomUUID()
      await db
        .prepare(
          "INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin, created_by, agent_name, account_name) VALUES (?, 'h', 'personal', 'price_x', 1, ?, 'u-1', 'Helper', 'Acme')"
        )
        .bind(first, origin)
        .run()
      const accountOf = async () =>
        (
          await db
            .prepare('SELECT account_id FROM checkout_orders WHERE id = ?')
            .bind(first)
            .first<{ account_id: string | null }>()
        )?.account_id
      const calls: string[][] = []
      const maker = {
        async createAccount(uid: string, name: string) {
          calls.push([uid, name])
          return { id: 'c7k2mq' }
        },
      }
      // No directory, or Keycloak fails: 503 so Stripe retries; no account.
      await expect(openAccount(db, first, undefined)).rejects.toMatchObject({
        status: 503,
      })
      await expect(
        openAccount(db, first, {
          createAccount: async () => {
            throw new Error('down')
          },
        })
      ).rejects.toMatchObject({ status: 503 })
      expect(await accountOf()).toBeNull()
      await openAccount(db, first, maker)
      await openAccount(db, first, maker)
      expect(calls).toEqual([['u-1', 'Acme']])
      expect(await accountOf()).toBe('c7k2mq')
      const log = await db
        .prepare(
          'SELECT actor_uid, action, target FROM account_audit WHERE account_id = ?'
        )
        .bind('c7k2mq')
        .all()
      expect(log.results).toEqual([
        { actor_uid: 'u-1', action: 'account.create', target: first },
      ])
      // An anonymous /buy order or an order of an account makes none.
      await openAccount(db, orderId, maker)
      expect(calls).toHaveLength(1)
    })
    it('fails closed without a limiter or with live keys and enforces the native rate limit', async () => {
      await reconfigure({ ratelimits: {} })
      expect((await getStatus()).status).toBe(503)
      for (const key of [
        'sk_live_synthetic',
        'sk_org_synthetic',
        'pk_test_synthetic',
        'unknown',
        '',
      ]) {
        const before = stripeRequests
        await reconfigure({
          bindings: {
            CHECKOUT_ORIGIN: origin,
            STRIPE_SECRET_KEY: key,
            STRIPE_WEBHOOK_SECRET: secret,
          },
        })
        expect((await getStatus()).status).toBe(503)
        expect(stripeRequests).toBe(before)
      }
      // A restricted live key: the anonymous order route is closed
      // (refused before Turnstile or Stripe), and a sandbox event is
      // refused.
      {
        const before = stripeRequests
        await reconfigure({
          bindings: {
            CHECKOUT_ORIGIN: origin,
            STRIPE_SECRET_KEY: 'rk_live_synthetic',
            STRIPE_WEBHOOK_SECRET: secret,
            CHECKOUT_CATALOGUE: JSON.stringify([
              {
                sku: 'synthetic',
                label: 'Synthetic',
                price_id: 'price_synthetic',
                price_state: 'draft',
              },
            ]),
          },
        })
        const anonymous = await post('/checkout/orders', {
          sku: 'synthetic',
          turnstile_token: 'synthetic',
        })
        expect(anonymous.status).toBe(410)
        expect((await event('evt_sandbox_in_live')).status).toBe(400)
        expect(stripeRequests).toBe(before)
      }
      // A locked price does not sell live here either: live plans sell
      // only in the console, with the price and cancel terms on screen.
      {
        const before = stripeRequests
        await reconfigure({
          bindings: {
            CHECKOUT_ORIGIN: origin,
            STRIPE_SECRET_KEY: 'rk_live_synthetic',
            STRIPE_WEBHOOK_SECRET: secret,
            CHECKOUT_CATALOGUE: JSON.stringify([
              {
                sku: 'synthetic',
                label: 'Synthetic',
                price_id: 'price_synthetic',
                price_state: 'locked',
              },
            ]),
          },
        })
        const anonymous = await post('/checkout/orders', {
          sku: 'synthetic',
          turnstile_token: 'synthetic',
        })
        expect(anonymous.status).toBe(410)
        expect(stripeRequests).toBe(before)
      }
      await reconfigure({
        bindings: {
          CHECKOUT_ORIGIN: origin,
          STRIPE_SECRET_KEY: 'rk_test_synthetic',
          STRIPE_WEBHOOK_SECRET: secret,
        },
      })
      // No capability is needed to prove the restricted key reaches owner refusal.
      expect((await getStatus({ cookie: '' })).status).toBe(404)
      await reconfigure({
        ratelimits: {
          CHECKOUT_LIMITER: {
            namespace_id: '2',
            simple: { limit: 1, period: 60 },
          },
        },
      })
      expect((await getStatus({ cookie: '' })).status).toBe(404)
      expect((await getStatus({ cookie: '' })).status).toBe(429)
      await reconfigure({})
    }, 30000)
    it('takes a paid event with no queue bound: the order runner reads D1, the outbox row stays unsent', async () => {
      await reconfigure({ queueProducers: {} })
      // setOptions replaces every runtime stub.
      db = await mf.getD1Database('CHECKOUT_DB', 'checkout')
      const before = received.length
      expect((await event('evt_no_queue')).status).toBe(200)
      expect(
        await db
          .prepare('SELECT sent_at FROM checkout_outbox WHERE event_id = ?')
          .bind('evt_no_queue')
          .first('sent_at')
      ).toBeNull()
      expect((await (await mf.getWorker('checkout')).scheduled()).outcome).toBe(
        'ok'
      )
      expect(received.length).toBe(before)
      await reconfigure({})
    })
  }
)

// Grants (13 Nov 2026): the console database says what an account
// may buy at a discount, and the checkout applies the coupon itself.
describe('account order with a grant', () => {
  function setup(
    live: boolean,
    grants: Record<string, string>,
    state: string,
    gst = true,
    waiver: { percent_off: number | null; duration: string } = {
      percent_off: 100,
      duration: 'forever',
    }
  ) {
    const rows: unknown[][] = []
    const sent: URLSearchParams[] = []
    let saved: Record<string, unknown> | null = null
    const db = {
      prepare(sql: string) {
        let args: unknown[] = []
        const statement = {
          bind(...values: unknown[]) {
            args = values
            return statement
          },
          async first() {
            if (sql.includes('checkout_orders')) return saved
            const promotion = grants[args[0] + '/' + args[1]]
            return sql.includes('account_grants') && promotion
              ? { promotion }
              : null
          },
          async all() {
            const results = Object.entries(grants)
              .filter(([k]) => k.startsWith(args[0] + '/'))
              .map(([k, promotion]) => ({ sku: k.split('/')[1], promotion }))
            return { results }
          },
          async run() {
            rows.push([sql, ...args])
            if (sql.startsWith('INSERT INTO checkout_orders')) {
              saved = { id: args[0], selection: args[13] }
              const snapshot = JSON.parse(String(args[11]))
              const body = new URLSearchParams()
              if (snapshot.discounts)
                body.set('discounts[0][coupon]', snapshot.discounts[0].coupon)
              body.set(
                'payment_method_collection',
                snapshot.payment_method_collection
              )
              if (snapshot.line_items[0].tax_rates)
                body.set(
                  'line_items[0][tax_rates][0]',
                  snapshot.line_items[0].tax_rates[0]
                )
              sent.push(body)
            }
            return {}
          },
        }
        return statement
      },
    }
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.url)
      if (url.pathname === '/v1/prices/price_1')
        return Response.json({
          id: 'price_1',
          active: true,
          livemode: live,
          type: 'recurring',
        })
      if (url.pathname === '/v1/coupons/co_ours')
        return Response.json({ id: 'co_ours', livemode: live, ...waiver })
      const body = new URLSearchParams(String(init?.body))
      sent.push(body)
      return Response.json({
        id: 'cs_1',
        livemode: live,
        metadata: { order_id: body.get('metadata[order_id]') },
        url: 'https://checkout.stripe.com/c/pay/x',
      })
    })
    const env: CheckoutEnv = {
      STRIPE_PUBLISHABLE_KEY: live ? 'pk_live_synthetic' : 'pk_test_synthetic',
      STRIPE_SECRET_KEY: live ? 'rk_live_synthetic' : 'rk_test_synthetic',
      STRIPE_WEBHOOK_SECRET: 'whsec_synthetic',
      CHECKOUT_ORIGIN: 'https://console.example',
      CHECKOUT_DB: db as unknown as D1Database,
      CHECKOUT_LIMITER: { limit: async () => ({ success: true }) },
      CHECKOUT_CATALOGUE: JSON.stringify([
        {
          sku: 'team-server',
          label: 'Team',
          price_id: 'price_1',
          price_state: state,
        },
      ]),
      CHECKOUT_COUPONS: JSON.stringify({
        ours: { coupon: 'co_ours', products: ['team-server'] },
        other: { coupon: 'co_other', products: ['personal'] },
      }),
      ...(gst
        ? {
            GST_TAX_RATES: JSON.stringify({
              exclusive: 'txr_ex',
              inclusive: 'txr_inc',
            }),
          }
        : {}),
    }
    const order = (accountId: string | null) =>
      createAccountOrder(env, {
        accountId,
        uid: 'u-1',
        sku: 'team-server',
        agentName: 'Arc',
        requestId: crypto.randomUUID(),
      }).then(
        () => 200,
        (e) => (e instanceof Rejection ? e.status : -1)
      )
    return { order, rows, sent, env }
  }
  afterAll(() => vi.unstubAllGlobals())

  it('binds one simulated purchase to the named owner without inheriting live tax or grants', async () => {
    const t = setup(
      true,
      { [`${installation.staffAccount}/personal`]: 'other' },
      'draft'
    )
    const email = 'test@example.org'
    const buyer = Buffer.from(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email))
    ).toString('hex')
    const g = {
      account: installation.staffAccount,
      buyer,
      order: crypto.randomUUID(),
      price: 'price_test',
    }
    const env = {
      ...t.env,
      SANDBOX_ORDER: JSON.stringify(g),
      SANDBOX_CHECKOUT_KEY: 'rk_test_' + 'a'.repeat(24),
      SANDBOX_WEBHOOK_SECRET: 'whsec_' + 'b'.repeat(24),
    }
    const input = {
      accountId: g.account,
      sku: 'personal-sandbox',
      uid: 'u-1',
      agentName: 'Proof',
      requestId: crypto.randomUUID(),
    }
    const provider = vi.fn(async () =>
      Response.json({
        id: g.price,
        active: true,
        livemode: false,
        type: 'recurring',
        currency: 'aud',
        unit_amount: 86500,
      })
    )
    vi.stubGlobal('fetch', provider)
    await expect(
      createAccountOrder(env, input, 'other@example.org')
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      createAccountOrder(env, { ...input, accountId: 'c0test' }, email)
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      createAccountOrder(
        { ...env, SANDBOX_CHECKOUT_KEY: env.STRIPE_SECRET_KEY },
        input,
        email
      )
    ).rejects.toMatchObject({ status: 403 })
    expect(provider).not.toHaveBeenCalled()
    await expect(createAccountOrder(env, input, email)).resolves.toEqual({
      order_id: g.order,
    })
    expect(t.rows[0][3]).toBe('personal')
    expect(t.rows[0][15]).toBe(0)
    expect(t.sent[0].has('discounts[0][coupon]')).toBe(false)
    expect(t.sent[0].has('line_items[0][tax_rates][0]')).toBe(false)
    expect(
      (await orderEnv(env, g.account, email, g.order)).STRIPE_SECRET_KEY
    ).toBe(env.SANDBOX_CHECKOUT_KEY)
    expect(await orderEnv(env, g.account, email, crypto.randomUUID())).toBe(env)
    const payload = JSON.stringify({
      object: 'event',
      id: 'evt_synthetic',
      type: 'invoice.paid',
      livemode: false,
      data: { object: { livemode: false } },
    })
    const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret: env.SANDBOX_WEBHOOK_SECRET,
    })
    const send = (path: string) =>
      handleCheckout(
        new Request(origin + '/webhooks/stripe' + path, {
          method: 'POST',
          headers: { 'stripe-signature': signature },
          body: payload,
        }),
        env
      )
    expect((await send('')).status).toBe(400)
    expect((await send('?sandbox=1')).status).toBe(200)
    expect(t.rows).toHaveLength(1)
    const metadata = { order_id: g.order }
    const invoice = {
      id: 'in_example',
      status: 'paid',
      billing_reason: 'subscription_create',
      livemode: false,
      parent: {
        subscription_details: { metadata, subscription: 'sub_example' },
      },
    }
    const receipt = JSON.stringify({
      object: 'event',
      id: 'evt_test',
      type: 'invoice.paid',
      livemode: false,
      data: { object: invoice },
    })
    const sign = await Stripe.webhooks.generateTestHeaderStringAsync({
      payload: receipt,
      secret: env.SANDBOX_WEBHOOK_SECRET,
    })
    const batch = vi.fn(async (writes: unknown[]) => writes)
    const checkoutDB = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          sql,
          args,
          first: async () => ({
            id: g.order,
            account_id: g.account,
            session_id: 'cs_test',
            created_by: 'u-1',
            sku: 'personal',
            price_id: g.price,
            request_livemode: 0,
          }),
        }),
      }),
      batch,
    }
    const deliver = () =>
      handleCheckout(
        new Request(origin + '/webhooks/stripe?sandbox=1', {
          method: 'POST',
          headers: { 'stripe-signature': sign },
          body: receipt,
        }),
        { ...env, CHECKOUT_DB: checkoutDB as unknown as D1Database }
      )
    const session = {
      status: 'complete',
      livemode: false,
      metadata,
      mode: 'subscription',
      payment_status: 'paid',
      subscription: 'sub_other',
    }
    const sub = {
      livemode: false,
      metadata,
      latest_invoice: invoice.id,
      items: { data: [{ price: { id: g.price }, quantity: 1 }] },
    }
    provider.mockResolvedValueOnce(Response.json(session))
    expect((await deliver()).status).toBe(400)
    expect(batch).not.toHaveBeenCalled()
    session.subscription = 'sub_example'
    provider
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json(sub))
    expect((await deliver()).status).toBe(200)
    expect(batch).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        sql: expect.stringContaining('INSERT INTO stripe_events'),
        args: ['evt_test', g.order, 'sub_example', expect.any(Number)],
      }),
      expect.objectContaining({
        sql: expect.stringContaining('paid_at IS NULL'),
        args: [expect.any(Number), g.order],
      }),
    ])
  })
  it('shows a live draft plan for sale only to an account whose grant covers it', async () => {
    const onSale = async (t: { env: CheckoutEnv }, account: string | null) =>
      (await accountProducts(t.env, account))[0].on_sale
    const t = setup(
      true,
      {
        [`${installation.staffAccount}/team-server`]: 'ours',
        'other/team-server': 'other',
      },
      'draft'
    )
    expect(await onSale(t, installation.staffAccount)).toBe(true)
    // The grant's coupon covers another product only.
    expect(await onSale(t, 'other')).toBe(false)
    // A first box has no account, so no grant.
    expect(await onSale(t, null)).toBe(false)
    expect(await onSale(setup(true, {}, 'locked'), null)).toBe(true)
    expect(await onSale(setup(false, {}, 'draft'), null)).toBe(true)
  })

  it('puts the coupon of the grant on the session; no code is typed', async () => {
    const t = setup(
      true,
      { [`${installation.staffAccount}/team-server`]: 'ours' },
      'draft'
    )
    expect(await t.order(installation.staffAccount)).toBe(200)
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0].get('discounts[0][coupon]')).toBe('co_ours')
    expect(t.sent[0].get('allow_promotion_codes')).toBeNull()
    expect(t.sent[0].get('payment_method_collection')).toBe('if_required')
    // The coupon is fixed on the order row, for an exact replay.
    expect(t.rows[0][11]).toBe('co_ours')
  })

  it('sells a draft price live only with a grant that covers the product', async () => {
    for (const grants of [
      {},
      { 'c9other/team-server': 'ours' },
      { [`${installation.staffAccount}/team-server`]: 'other' },
      { [`${installation.staffAccount}/team-server`]: 'gone' },
    ] as Record<string, string>[]) {
      const t = setup(true, grants, 'draft')
      expect(await t.order(installation.staffAccount)).toBe(403)
      expect(await t.order(null)).toBe(403)
      expect(t.sent).toHaveLength(0)
      expect(t.rows).toHaveLength(0)
    }
  })

  it('sells a locked price live to any account, with no discount', async () => {
    const t = setup(true, {}, 'locked')
    expect(await t.order('c7k2mq')).toBe(200)
    expect(t.sent[0].get('discounts[0][coupon]')).toBeNull()
    expect(t.rows[0][11]).toBeNull()
  })

  it('adds GST 10% on top of the ex GST box price', async () => {
    const t = setup(true, {}, 'locked')
    expect(await t.order('c7k2mq')).toBe(200)
    expect(t.sent[0].get('line_items[0][tax_rates][0]')).toBe('txr_ex')
  })

  it('refuses a live paid sale with no GST tax rate, before any order row', async () => {
    const t = setup(true, {}, 'locked', false)
    expect(await t.order('c7k2mq')).toBe(503)
    expect(t.sent).toHaveLength(0)
    expect(t.rows).toHaveLength(0)
  })

  it('still sells a fully waived live order before the tax rate is placed', async () => {
    const t = setup(
      true,
      { [`${installation.staffAccount}/team-server`]: 'ours' },
      'draft',
      false
    )
    expect(await t.order(installation.staffAccount)).toBe(200)
    expect(t.sent[0].get('line_items[0][tax_rates][0]')).toBeNull()
  })

  it('refuses a live part discount or a first-invoice waiver with no GST tax rate', async () => {
    for (const waiver of [
      { percent_off: 50, duration: 'forever' },
      { percent_off: 100, duration: 'once' },
      { percent_off: null, duration: 'forever' },
    ]) {
      const t = setup(
        true,
        { [`${installation.staffAccount}/team-server`]: 'ours' },
        'draft',
        false,
        waiver
      )
      expect(await t.order(installation.staffAccount)).toBe(503)
      expect(t.sent).toHaveLength(0)
      expect(t.rows).toHaveLength(0)
    }
  })

  it('fails closed on a bad GST tax rate value', async () => {
    for (const bad of [
      '{',
      '{}',
      '{"exclusive":"txr_a"}',
      '{"exclusive":"x","inclusive":"txr_b"}',
    ])
      expect(() => gstRates({ GST_TAX_RATES: bad })).toThrow(Rejection)
    expect(gstRates({})).toBeNull()
  })

  it('keeps the sandbox open for a draft price', async () => {
    const t = setup(false, {}, 'draft')
    expect(await t.order('c7k2mq')).toBe(200)
  })
})
