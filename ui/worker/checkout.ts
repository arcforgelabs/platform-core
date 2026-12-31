import Stripe from 'stripe'
import { bindTrial, type PaygBindings } from './billing/payg-bindings'
import { cancelWrite } from './cancel-feedback'
import { creditEvent, meterOrder, type CreditsEnv } from './credits'
import { consoleData, trialData, type DataEnv } from './data'
import type { ConsoleDb } from './db'
import { reportPurchase, type ErrorsEnv } from './errors'

// Optional until platform activation; missing bindings always fail closed.
// The database bindings are in DataEnv (data.ts).
export interface CheckoutEnv extends DataEnv, PaygBindings {
  PROVISIONING_QUEUE?: Queue<ProvisioningReference>
  CHECKOUT_LIMITER?: {
    limit(input: { key: string }): Promise<{ success: boolean }>
  }
  CHECKOUT_ORIGIN?: string
  CHECKOUT_CATALOGUE?: string
  TURNSTILE_SITE_KEY?: string
  TURNSTILE_SECRET_KEY?: string
  STRIPE_PUBLISHABLE_KEY?: string
  SANDBOX_ORDER?: string
  SANDBOX_CHECKOUT_KEY?: string
  SANDBOX_WEBHOOK_SECRET?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  // tofu/stripe's coupons (tofu/console): {promotion: {coupon, products}}.
  // A grant (account_grants) names a promotion; the checkout applies it.
  CHECKOUT_COUPONS?: string
  // tofu/stripe's GST tax rates (tofu/console): {exclusive, inclusive}.
  // Box prices are ex GST (exclusive); credit packs include GST (inclusive).
  GST_TAX_RATES?: string
  // tofu/stripe's customer portal configuration (tofu/console): card,
  // invoices and cancel with a reason step (routes/billing.ts).
  PORTAL_CONFIGURATION?: string
  // Single verified read-only pilot, <test|live>:<account>:<customer>.
  BILLING_SHADOW?: string
  // Test-only rated usage after paired 0048/24 installation.
  BILLING_RATED_USAGE?: string
  // A separate, payment-method-only Stripe configuration in test mode.
  BILLING_SANDBOX_PORTAL?: string
  // "automatic" (tofu/console stripe_tax): Stripe Tax decides GST from the
  // buyer's billing address, in place of the fixed GST_TAX_RATES.
  STRIPE_TAX?: string
}
export interface ProvisioningReference {
  schema_version: 1
  source: 'stripe'
  event_id: string
  subscription_id: string
  order_id: string
}
type Product = {
  sku: string
  label: string
  price_id: string
  // The catalogue's price state. Only a locked price is on sale to everyone
  // in live mode; a draft price sells only through a grant.
  price_state?: string
  // A$ a month, ex GST (catalogue/boxes.json). The order is refused when the
  // Stripe price differs, so the plan list never shows another amount.
  price_aud_month?: number | null
  // The box's monthly model spend limit on ClawRouter (a hard stop), at our
  // cost. Never shown: the customer sees only the share used.
  router_budget_aud_month?: number | null
  // The plan card's sub line (catalogue/plan-copy.json).
  summary?: string | null
}
// What the plan list shows before payment (16 Nov 2026: show the
// offer and the spend fairly). gst_percent is 10 only when the GST rates are
// placed, as Checkout then adds them; cancel_anytime only when the customer
// portal (cancel at the end of the paid month) is configured.
export type Offer = {
  sku: string
  label: string
  price_aud_month?: number
  gst_percent?: number
  // Stripe Tax: GST only for a buyer in Australia; none abroad.
  gst_australia_only?: boolean
  summary?: string
  // The plan holds a monthly AI allowance with a hard stop. Its amount is
  // our cost, so the offer never names it (16 Nov 2026: the
  // customer sees AI use as a percentage of the allowance).
  ai_allowance?: boolean
  cancel_anytime?: boolean
  // false: the buy button would be refused (a live draft price and no
  // grant of the account covers it). The console shows it, not for sale.
  on_sale?: boolean
}
const amount = (v: unknown) =>
  v === undefined ||
  v === null ||
  (typeof v === 'number' && Number.isFinite(v) && v > 0)
type Order = {
  request_livemode?: number
  request_version?: number
  request_params?: string | null
  request_id?: string | null
  selection?: string | null
  created_by?: string | null
  account_name?: string | null
  id: string
  capability_hash: string
  sku: string
  price_id: string
  created_at: number
  origin: string
  session_id: string | null
  account_id?: string | null
  coupon?: string | null
}
export class Rejection extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}
const reject = (status: number, message: string): never => {
  throw new Rejection(status, message)
}
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
function catalogue(env: CheckoutEnv): Product[] {
  const rows: unknown = JSON.parse(env.CHECKOUT_CATALOGUE || '[]')
  if (
    !Array.isArray(rows) ||
    rows.some(
      (p) =>
        !p ||
        typeof p.sku !== 'string' ||
        typeof p.label !== 'string' ||
        !['draft', 'locked', undefined].includes(p.price_state) ||
        !amount(p.price_aud_month) ||
        !amount(p.router_budget_aud_month) ||
        (p.summary != null && typeof p.summary !== 'string') ||
        !/^price_[a-zA-Z0-9]+$/.test(p.price_id)
    ) ||
    new Set(rows.map((p) => p.sku)).size !== rows.length
  )
    reject(503, 'Catalogue unavailable')
  return rows as Product[]
}
// A retired or repriced plan keeps its original order code.
export function orderPlan(env: CheckoutEnv, sku: string, priceId: string) {
  try {
    return (
      catalogue(env).find((p) => p.sku === sku && p.price_id === priceId)
        ?.label || sku
    )
  } catch {
    return sku
  }
}

// The plan's monthly AI allowance in A$ at our cost, or null (no plan, no
// allowance, or no readable catalogue). credits.ts adds it to Metronome for
// each paid month.
export function planAllowance(env: CheckoutEnv, sku: string): number | null {
  try {
    return (
      catalogue(env).find((p) => p.sku === sku)?.router_budget_aud_month ?? null
    )
  } catch {
    return null
  }
}
// The key's prefix sets the mode: a sandbox key (sk_test_ or rk_test_) or a
// restricted live key (rk_live_). An unrestricted live key is refused.
export function keyMode(key: string | undefined): boolean | null {
  if (/^(?:sk|rk)_test_.+/.test(key || '')) return false
  if (/^rk_live_.+/.test(key || '')) return true
  return null
}
type Coupon = { coupon: string; products: string[] }
export function coupons(env: CheckoutEnv): Record<string, Coupon> {
  let rows: unknown
  try {
    rows = JSON.parse(env.CHECKOUT_COUPONS || '{}')
  } catch {
    return reject(503, 'Checkout is not configured')
  }
  if (
    !rows ||
    typeof rows !== 'object' ||
    Array.isArray(rows) ||
    Object.values(rows).some(
      (c) =>
        !c ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(c.coupon) ||
        !Array.isArray(c.products) ||
        c.products.some((p: unknown) => typeof p !== 'string')
    )
  )
    reject(503, 'Checkout is not configured')
  return rows as Record<string, Coupon>
}
type GstRates = { exclusive: string; inclusive: string }
// The GST tax rates, or null when the deploy has none yet. A bad value
// fails closed.
export function gstRates(env: CheckoutEnv): GstRates | null {
  if (!env.GST_TAX_RATES) return null
  let rates: unknown
  try {
    rates = JSON.parse(env.GST_TAX_RATES)
  } catch {
    return reject(503, 'Checkout is not configured')
  }
  const r = rates as Partial<GstRates> | null
  if (
    !r ||
    typeof r !== 'object' ||
    Object.keys(r).length !== 2 ||
    !/^txr_[A-Za-z0-9]{1,64}$/.test(r.exclusive || '') ||
    !/^txr_[A-Za-z0-9]{1,64}$/.test(r.inclusive || '')
  )
    reject(503, 'Checkout is not configured')
  return r as GstRates
}
// Stripe Tax decides GST (16 Nov 2026: charge GST only to buyers in
// Australia). It reads the billing address that Checkout asks for: GST 10%
// for an address in Australia, where we are registered, and none for an
// address abroad (an export). A subscription keeps automatic tax on each
// later invoice. Without it, the fixed GST rate goes on every line,
// wherever the buyer is.
export function stripeTax(env: CheckoutEnv): boolean {
  if (env.STRIPE_TAX === undefined) return false
  if (env.STRIPE_TAX !== 'automatic') reject(503, 'Checkout is not configured')
  return true
}
// The GST part of a Checkout session and of its one line. Box prices are
// ex GST (exclusive); credit packs include GST (inclusive).
export function checkoutTax(env: CheckoutEnv, behaviour: keyof GstRates) {
  if (stripeTax(env))
    return {
      line: {},
      session: {
        automatic_tax: { enabled: true },
        billing_address_collection: 'required' as const,
        tax_id_collection: { enabled: true },
      },
    }
  const gst = gstRates(env)
  return { line: gst ? { tax_rates: [gst[behaviour]] } : {}, session: {} }
}
// Stripe Tax collects GST only where the account has a tax registration. A
// live sale that takes money needs the active one for Australia, or no
// buyer would pay GST.
export async function australiaRegistered(stripe: Stripe): Promise<boolean> {
  try {
    const list = await stripe.tax.registrations.list({
      status: 'active',
      limit: 100,
    })
    return list.data.some((r) => r.country === 'AU')
  } catch {
    return false
  }
}
// What the order may be sold as: the coupon of the account's grant for this
// product, or none. In live mode a draft price sells only with a grant
// (12 and 13 Nov 2026: draft prices are never sold; go-live drips
// in). The discount is ours to apply: no person types a code.
async function admit(
  env: CheckoutEnv,
  db: ConsoleDb,
  live: boolean,
  product: Product,
  accountId: string | null
): Promise<string | null> {
  const grant = accountId
    ? await db
        .prepare(
          'SELECT promotion FROM account_grants WHERE account_id = ? AND sku = ?'
        )
        .bind(accountId, product.sku)
        .first<{ promotion: string }>()
    : null
  const known = grant ? coupons(env)[grant.promotion] : undefined
  const coupon =
    known && known.products.includes(product.sku) ? known.coupon : null
  if (live && product.price_state !== 'locked' && !coupon)
    reject(403, 'This product is not on sale yet')
  return coupon
}
// Box prices are ex GST, so a live sale that takes money needs the GST tax
// rate. With no rate placed yet, only an order that never pays sells: its
// coupon is 100% off forever, as Stripe (not our config) says. A part
// discount or a first-invoice waiver would charge with no GST, so it is
// refused. Called before the order row, so a refusal leaves nothing behind.
async function requireGst(
  env: CheckoutEnv,
  stripe: Stripe,
  live: boolean,
  coupon: string | null | undefined
) {
  if (!live) return
  if (stripeTax(env) ? await australiaRegistered(stripe) : gstRates(env)) return
  if (coupon) {
    const c = await stripe.coupons.retrieve(coupon)
    if (
      c.livemode === live &&
      c.percent_off === 100 &&
      c.duration === 'forever'
    )
      return
  }
  reject(503, 'Checkout is not configured')
}
function configured(env: CheckoutEnv, webhookOnly = false) {
  const live = keyMode(env.STRIPE_SECRET_KEY)
  const data = consoleData(env)
  if (
    live === null ||
    !data ||
    !env.STRIPE_WEBHOOK_SECRET ||
    !env.CHECKOUT_ORIGIN ||
    new URL(env.CHECKOUT_ORIGIN).origin !== env.CHECKOUT_ORIGIN ||
    (!env.CHECKOUT_ORIGIN.startsWith('https://') &&
      !(
        webhookOnly &&
        live === false &&
        env.CHECKOUT_ORIGIN === 'http://127.0.0.1:32886'
      ))
  )
    reject(503, 'Checkout is not configured')
  return {
    live: live!,
    db: data!.system(),
    stripe: new Stripe(env.STRIPE_SECRET_KEY!, {
      httpClient: Stripe.createFetchHttpClient(),
      maxNetworkRetries: 0,
      timeout: 10000,
    }),
  }
}
async function bounded(request: Request, max: number) {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      reject(413, 'Request too large')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
    bytes
  )
}
async function input(request: Request) {
  try {
    return JSON.parse(await bounded(request, 8192)) as Record<string, unknown>
  } catch (e) {
    if (e instanceof Rejection) throw e
    return reject(400, 'Invalid JSON')
  }
}
async function hash(value: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    ),
    (b) => b.toString(16).padStart(2, '0')
  ).join('')
}
async function limited(request: Request, env: CheckoutEnv) {
  const ip = request.headers.get('CF-Connecting-IP')
  if (!env.CHECKOUT_LIMITER || !ip)
    reject(503, 'Checkout protection unavailable')
  if (!(await env.CHECKOUT_LIMITER!.limit({ key: await hash(ip!) })).success)
    reject(429, 'Too many requests. Try again later.')
}
async function owner(request: Request, db: ConsoleDb) {
  // Cookie holds order UUID + random secret; only the hash grants access.
  const raw = request.headers
    .get('cookie')
    ?.match(/(?:^|;\s*)__Host-checkout=([a-f0-9-]{36})\.([a-f0-9]{64})(?:;|$)/)
  if (!raw) reject(404, 'Order not found')
  const order = await db
    .prepare(
      'SELECT * FROM checkout_orders WHERE id = ? AND capability_hash = ?'
    )
    .bind(raw![1], await hash(raw![2]))
    .first<Order>()
  if (!order) reject(404, 'Order not found')
  return order!
}
async function verifyHuman(request: Request, env: CheckoutEnv, token: unknown) {
  if (
    !env.TURNSTILE_SECRET_KEY ||
    typeof token !== 'string' ||
    !token ||
    token.length > 2048
  )
    reject(400, 'Complete the security check')
  const result = await fetch(
    'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    {
      method: 'POST',
      body: new URLSearchParams({
        secret: env.TURNSTILE_SECRET_KEY!,
        response: token as string,
        remoteip: request.headers.get('CF-Connecting-IP')!,
      }),
      signal: AbortSignal.timeout(10000),
    }
  )
  const body = (await result.json()) as {
    success?: boolean
    hostname?: string
    action?: string
  }
  if (
    !result.ok ||
    body.success !== true ||
    body.hostname !== new URL(env.CHECKOUT_ORIGIN!).hostname ||
    body.action !== 'checkout'
  )
    reject(400, 'Security check failed. Try again.')
}
async function createSession(
  order: Order,
  env: CheckoutEnv,
  returnPath = '/buy/status'
) {
  const { db, stripe, live } = configured(env)
  if (order.session_id) {
    const session = await stripe.checkout.sessions.retrieve(order.session_id)
    if (session.livemode !== live || session.metadata?.order_id !== order.id)
      reject(502, 'Provider order mismatch')
    return session
  }
  // Stripe may prune keys after 24 hours. Never recreate an uncertain old effect.
  if (Date.now() - order.created_at >= 23 * 3600000)
    reject(409, 'Order expired. Contact support before starting again.')
  // Versions 2 (embedded) and 3 (Stripe's page) replay their saved request.
  if ((order.request_version ?? 1) >= 2) {
    if (order.request_livemode !== Number(live))
      reject(409, 'Order mode changed. Contact support.')
    if (!order.request_params) reject(409, 'Order needs support reconciliation')
    const session = await stripe.checkout.sessions.create(
      JSON.parse(order.request_params!) as Stripe.Checkout.SessionCreateParams,
      {
        idempotencyKey: `checkout-v${order.request_version}-${order.id}`,
        apiVersion: '2026-10-28.endive',
      }
    )
    if (session.livemode !== live || session.metadata?.order_id !== order.id)
      reject(502, 'Provider order mismatch')
    await db
      .prepare('UPDATE checkout_orders SET session_id = ? WHERE id = ?')
      .bind(session.id, order.id)
      .run()
    return session
  }
  // Box prices are ex GST. A live sale that takes money must add GST 10%.
  await requireGst(env, stripe, live, order.coupon)
  const tax = checkoutTax(env, 'exclusive')
  const session = await stripe.checkout.sessions.create(
    {
      mode: 'subscription',
      line_items: [{ price: order.price_id, quantity: 1, ...tax.line }],
      ...tax.session,
      client_reference_id: order.id,
      metadata: { order_id: order.id },
      subscription_data: { metadata: { order_id: order.id } },
      // The cost lever (12 and 13 November 2026): a waived price or
      // a deal is a Stripe coupon that the account's grant names. We put it
      // on the session; no person types a code. The order, subscription and
      // account are the same as any other. A fully waived order asks for
      // no card.
      ...(order.coupon ? { discounts: [{ coupon: order.coupon }] } : {}),
      payment_method_collection: 'if_required',
      success_url: order.origin + returnPath,
      cancel_url: order.origin + returnPath,
    },
    { idempotencyKey: 'checkout-v1-' + order.id }
  )
  if (session.livemode !== live) reject(502, 'Unexpected provider mode')
  await db
    .prepare('UPDATE checkout_orders SET session_id = ? WHERE id = ?')
    .bind(session.id, order.id)
    .run()
  return session
}
async function status(order: Order, stripe: Stripe, live: boolean) {
  if (!order.session_id) return { status: 'pending' }
  const session = await stripe.checkout.sessions.retrieve(order.session_id, {
    expand: ['line_items'],
  })
  if (
    session.livemode !== live ||
    session.metadata?.order_id !== order.id ||
    session.line_items?.data.length !== 1 ||
    session.line_items.data[0].price?.id !== order.price_id ||
    session.line_items.data[0].quantity !== 1
  )
    reject(502, 'Provider order mismatch')
  if (!session.subscription)
    return { status: session.status === 'expired' ? 'failure' : 'pending' }
  const subscription = await stripe.subscriptions.retrieve(
    typeof session.subscription === 'string'
      ? session.subscription
      : session.subscription.id,
    { expand: ['latest_invoice'] }
  )
  if (
    subscription.livemode !== live ||
    subscription.metadata.order_id !== order.id ||
    subscription.items.data.length !== 1 ||
    subscription.items.data[0].price.id !== order.price_id
  )
    reject(502, 'Provider subscription mismatch')
  const invoice = subscription.latest_invoice
  let paymentFailed = false
  if (invoice && typeof invoice !== 'string') {
    if (invoice.livemode !== live) reject(502, 'Unexpected provider mode')
    paymentFailed = ['void', 'uncollectible'].includes(invoice.status || '')
    if (invoice.status === 'open') {
      const payments = await stripe.invoicePayments.list({
        invoice: invoice.id,
        limit: 100,
        expand: ['data.payment.payment_intent'],
      })
      const payment = payments.data.find((p) => p.is_default)
      const intent = payment?.payment.payment_intent
      if (
        (payment && payment.livemode !== live) ||
        (intent && typeof intent !== 'string' && intent.livemode !== live)
      )
        reject(502, 'Unexpected provider mode')
      paymentFailed ||=
        payment?.status === 'canceled' ||
        Boolean(
          intent &&
          typeof intent !== 'string' &&
          (intent.status === 'canceled' ||
            (intent.status === 'requires_payment_method' &&
              intent.last_payment_error))
        )
    }
  }
  const paid =
    invoice &&
    typeof invoice !== 'string' &&
    invoice.livemode === live &&
    invoice.status === 'paid'
  return {
    status:
      paid && subscription.status === 'active'
        ? 'confirmed'
        : paymentFailed ||
            ['past_due', 'unpaid', 'canceled', 'incomplete_expired'].includes(
              subscription.status
            )
          ? 'failure'
          : 'pending',
  }
}
// The order runner (platform-order-runner) reads paid orders from D1 through
// the runner API (runner.ts), so the queue is optional: with none bound, the
// outbox rows stay unsent as a record and nothing waits on them.
export async function flushCheckoutOutbox(env: CheckoutEnv) {
  const db = consoleData(env)?.system()
  if (!db) throw new Error('Checkout outbox unavailable')
  if (!env.PROVISIONING_QUEUE) return
  const rows = await db
    .prepare(
      'SELECT e.* FROM stripe_events e JOIN checkout_outbox o USING(event_id) WHERE o.sent_at IS NULL LIMIT 50'
    )
    .all<{ event_id: string; order_id: string; subscription_id: string }>()
  for (const row of rows.results) {
    await env.PROVISIONING_QUEUE.send({
      schema_version: 1,
      source: 'stripe',
      event_id: row.event_id,
      order_id: row.order_id,
      subscription_id: row.subscription_id,
    })
    await db
      .prepare('UPDATE checkout_outbox SET sent_at = ? WHERE event_id = ?')
      .bind(Date.now(), row.event_id)
      .run()
  }
}
// What the webhook needs from the accounts directory (keycloak.ts).
export interface AccountMaker {
  createAccount(
    uid: string,
    name: string,
    recipient: { orderId: string }
  ): Promise<{ id: string }>
}

// A new person's account is made on purchase of its first box: that is the
// onboarding path (an empty account is POST /api/accounts). The first paid
// invoice makes it and invites the buyer,
// who becomes Owner through the email link. If Keycloak fails, the webhook
// answers 503 and Stripe sends the event again: createAccount returns the
// buyer's open account, so a retry never makes a second one.
export async function openAccount(
  db: ConsoleDb,
  orderId: string,
  accounts: AccountMaker | undefined
) {
  const row = await db
    .prepare(
      'SELECT created_by, account_name FROM checkout_orders WHERE id = ? AND account_id IS NULL AND account_name IS NOT NULL'
    )
    .bind(orderId)
    .first<{ created_by: string; account_name: string }>()
  if (!row) return
  if (!accounts) reject(503, 'Accounts unavailable')
  let made: { id: string }
  try {
    made = await accounts!.createAccount(row.created_by, row.account_name, {
      orderId,
    })
  } catch {
    return reject(503, 'Account not made yet')
  }
  await db.batch([
    db
      .prepare(
        'UPDATE checkout_orders SET account_id = ? WHERE id = ? AND account_id IS NULL'
      )
      .bind(made.id, orderId),
    db
      .prepare(
        'INSERT INTO account_audit (account_id, actor_uid, action, target, at) VALUES (?, ?, ?, ?, ?)'
      )
      .bind(made.id, row.created_by, 'account.create', orderId, Date.now()),
  ])
}

export const TEST_OFFER = 'personal-sandbox'

type Grant = { account: string; buyer: string; order: string; price: string }

function grant(env: CheckoutEnv): Grant | undefined {
  if (!env.SANDBOX_ORDER) return
  let g: Grant
  try {
    g = JSON.parse(env.SANDBOX_ORDER) as Grant
    if (!g || typeof g !== 'object') return
  } catch {
    return
  }
  if (
    !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(g.account) ||
    !/^[a-f0-9]{64}$/.test(g.buyer) ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      g.order
    ) ||
    !/^price_[a-zA-Z0-9]+$/.test(g.price) ||
    !/^rk_test_[a-zA-Z0-9]{20,200}$/.test(env.SANDBOX_CHECKOUT_KEY ?? '') ||
    !/^whsec_[a-zA-Z0-9]{16,200}$/.test(env.SANDBOX_WEBHOOK_SECRET ?? '') ||
    env.SANDBOX_WEBHOOK_SECRET === env.STRIPE_WEBHOOK_SECRET ||
    keyMode(env.STRIPE_SECRET_KEY) !== true
  )
    return
  return g
}

function isolated(env: CheckoutEnv, g: Grant): CheckoutEnv {
  return {
    ...env,
    STRIPE_SECRET_KEY: env.SANDBOX_CHECKOUT_KEY,
    STRIPE_WEBHOOK_SECRET: env.SANDBOX_WEBHOOK_SECRET,
    STRIPE_PUBLISHABLE_KEY: undefined,
    CHECKOUT_CATALOGUE: JSON.stringify([
      {
        sku: 'personal',
        label: 'Sandbox',
        price_id: g.price,
        price_aud_month: 865,
      },
    ]),
    CHECKOUT_COUPONS: undefined,
    STRIPE_TAX: undefined,
    GST_TAX_RATES: undefined,
    PORTAL_CONFIGURATION: undefined,
  }
}

export async function permittedTest(
  env: CheckoutEnv,
  account: string | null,
  email: string
) {
  const g = grant(env)
  return g &&
    account === g.account &&
    email &&
    (await hash(email.trim().toLowerCase())) === g.buyer
    ? g
    : undefined
}

export async function orderEnv(
  env: CheckoutEnv,
  account: string | null,
  email: string,
  id: string
) {
  if (grant(env)?.order !== id) return env
  const g = await permittedTest(env, account, email)
  if (!g) return reject(403, 'Test purchase unavailable')
  return isolated(env, g)
}

// Only the initial invoice for this hosted session can authorize the runner.
// Never send test events to the live queue, credits ledger or account creator.
async function testInvoice(env: CheckoutEnv, g: Grant, event: Stripe.Event) {
  if (event.type !== 'invoice.paid') return json({ received: true })
  const invoice = event.data.object
  const details = invoice.parent?.subscription_details
  if (
    details?.metadata?.order_id !== g.order ||
    invoice.billing_reason !== 'subscription_create'
  )
    return json({ received: true })
  const sub =
    typeof details.subscription === 'string'
      ? details.subscription
      : details.subscription?.id
  const { db, stripe } = configured(env)
  const order = await db
    .prepare('SELECT * FROM checkout_orders WHERE id = ? AND account_id = ?')
    .bind(g.order, g.account)
    .first<Order>()
  if (
    !sub ||
    !order?.session_id ||
    order.request_livemode !== 0 ||
    order.sku !== 'personal' ||
    order.price_id !== g.price ||
    !order.created_by ||
    invoice.status !== 'paid' ||
    invoice.livemode !== false
  )
    return reject(400, 'Invalid test invoice')
  const session = await stripe.checkout.sessions.retrieve(order.session_id)
  if (
    session.livemode !== false ||
    session.metadata?.order_id !== g.order ||
    session.subscription !== sub ||
    session.status !== 'complete' ||
    session.payment_status !== 'paid' ||
    session.mode !== 'subscription'
  )
    return reject(400, 'Invalid test session')
  const subscription = await stripe.subscriptions.retrieve(sub)
  if (
    subscription.livemode !== false ||
    subscription.metadata.order_id !== g.order ||
    subscription.latest_invoice !== invoice.id ||
    subscription.items.data.length !== 1 ||
    subscription.items.data[0].price.id !== g.price ||
    subscription.items.data[0].quantity !== 1
  )
    return reject(400, 'Invalid test subscription')
  await db.batch([
    db
      .prepare(
        'INSERT INTO stripe_events(event_id, order_id, subscription_id, received_at) VALUES (?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING'
      )
      .bind(event.id, g.order, sub, Date.now()),
    db
      .prepare(
        'UPDATE checkout_orders SET paid_at = ? WHERE id = ? AND paid_at IS NULL'
      )
      .bind(Date.now(), g.order),
  ])
  return json({ received: true })
}

async function webhook(
  request: Request,
  env: CheckoutEnv,
  accounts: AccountMaker | undefined
) {
  const test = new URL(request.url).searchParams.get('sandbox') === '1'
  const g = grant(env)
  if (test) {
    if (!g) return reject(404, 'Unavailable')
    env = isolated(env, g)
  }
  const { db, stripe, live } = configured(env, true)
  if (!env.STRIPE_WEBHOOK_SECRET) reject(503, 'Webhook not configured')
  const payload = await bounded(request, 262144)
  let event: Stripe.Event
  try {
    event = await stripe.webhooks.constructEventAsync(
      payload,
      request.headers.get('stripe-signature') || '',
      env.STRIPE_WEBHOOK_SECRET!,
      300,
      Stripe.createSubtleCryptoProvider()
    )
  } catch {
    return reject(400, 'Invalid Stripe signature')
  }
  if (
    event.livemode !== live ||
    ('livemode' in event.data.object && event.data.object.livemode !== live)
  )
    reject(400, 'Events from the other Stripe mode are not accepted')
  if (test) return testInvoice(env, g!, event)
  let orderId: string | undefined
  let subscriptionId: string | undefined
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.async_payment_failed': {
      const session = event.data.object
      // A credit top-up (credits.ts): payment mode, no order.
      if (session.mode === 'payment' && session.metadata?.topup_id) {
        await creditEvent(env as CreditsEnv, event)
        return json({ received: true })
      }
      if (session.livemode !== live || session.mode !== 'subscription')
        reject(400, 'Invalid subscription')
      orderId = session.metadata?.order_id
      subscriptionId =
        typeof session.subscription === 'string'
          ? session.subscription
          : session.subscription?.id
      break
    }
    case 'invoice.paid':
    case 'invoice.payment_failed': {
      const details = event.data.object.parent?.subscription_details
      orderId = details?.metadata?.order_id
      subscriptionId =
        typeof details?.subscription === 'string'
          ? details.subscription
          : details?.subscription?.id
      break
    }
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      orderId = event.data.object.metadata.order_id
      subscriptionId = event.data.object.id
      break
    default:
      return json({ received: true })
  }
  // A signed reference is still not build authority. Backend re-fetches all facts.
  if (!orderId || !subscriptionId) reject(400, 'Missing order reference')
  const order = await db
    .prepare(
      'SELECT id, sku, origin, request_livemode FROM checkout_orders WHERE id = ?'
    )
    .bind(orderId!)
    .first<{
      id: string
      sku: string
      origin: string
      request_livemode?: number
    }>()
  if (order?.origin === 'prepaid-sandbox')
    reject(400, 'Invalid subscription order')
  if (
    order?.request_livemode != null &&
    order.request_livemode !== Number(live)
  )
    return reject(400, 'Wrong order mode')
  if (!order) reject(400, 'Unknown order')
  const writes = [
    db
      .prepare(
        'INSERT INTO stripe_events(event_id, order_id, subscription_id, received_at) VALUES (?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING'
      )
      .bind(event.id, orderId!, subscriptionId!, Date.now()),
    db
      .prepare(
        'INSERT INTO checkout_outbox(event_id) VALUES (?) ON CONFLICT(event_id) DO NOTHING'
      )
      .bind(event.id),
  ]
  // Why the customer left, saved with the receipt (cancel-feedback.ts).
  const cancel = cancelWrite(db, event, orderId!)
  if (cancel) writes.push(cancel)
  // The first paid invoice marks the order paid (a record only: the build
  // still re-reads Stripe).
  const marksPaid = event.type === 'invoice.paid' ? writes.length : -1
  if (marksPaid >= 0)
    writes.push(
      db
        .prepare(
          'UPDATE checkout_orders SET paid_at = ? WHERE id = ? AND paid_at IS NULL'
        )
        .bind(Date.now(), orderId!)
    )
  const done = await db.batch(writes)
  // Notify the operator once per order, when this event is the one that marked it
  // paid (errors.ts reportPurchase). A Stripe retry finds paid_at set and
  // sends nothing.
  if (marksPaid >= 0 && done[marksPaid]?.meta?.changes === 1)
    await reportPurchase(
      { id: orderId!, sku: order!.sku, live },
      env as ErrorsEnv
    )
  if (event.type === 'invoice.paid') await openAccount(db, orderId!, accounts)
  // Failure after commit returns 503: Stripe retry or scheduled replay drains SAME queue.
  await flushCheckoutOutbox(env)
  // A paid plan's account is metered from now on, and each paid month adds
  // its AI allowance (credits.ts meterOrder). Only a lost allowance fails
  // this webhook (503), so Stripe sends it again; the writes above repeat
  // safely.
  if (event.type === 'invoice.paid') {
    const invoice = event.data.object
    const period = invoice.lines?.data?.[0]?.period
    await meterOrder(
      env as CreditsEnv,
      orderId!,
      invoice.id && period
        ? {
            invoice: invoice.id,
            start: period.start * 1000,
            end: period.end * 1000,
          }
        : undefined
    )
  }
  return json({ received: true })
}
export function trialFrom(env: CheckoutEnv) {
  if (!env.PAYG_TEST_SETTINGS) return
  return bindTrial(env, consoleData(env)?.system(), trialData(env)?.system())
}

export async function handleCheckout(
  request: Request,
  env: CheckoutEnv,
  accounts?: AccountMaker
): Promise<Response> {
  try {
    const path = new URL(request.url).pathname
    if (path === '/webhooks/stripe/payg') {
      if (request.method !== 'POST') reject(405, 'Method not allowed')
      const trial = trialFrom(env)
      if (!trial) return new Response(null, { status: 404 })
      return await trial.webhook(request)
    }
    if (path === '/webhooks/stripe') {
      if (request.method !== 'POST') reject(405, 'Method not allowed')
      return await webhook(request, env, accounts)
    }
    if (path === '/checkout/catalogue' && request.method === 'GET') {
      return json({
        products: catalogue(env).map(({ sku, label }) => ({ sku, label })),
        site_key: env.TURNSTILE_SITE_KEY || null,
      })
    }
    const { db, stripe, live } = configured(env)
    await limited(request, env)
    if (request.method === 'GET' && path === '/checkout/status')
      return json(await status(await owner(request, db), stripe, live))
    if (request.method !== 'POST') reject(405, 'Method not allowed')
    if (request.headers.get('origin') !== env.CHECKOUT_ORIGIN)
      reject(403, 'Origin not allowed')
    if (path === '/checkout/orders') {
      // Live plans sell only in the console, where the buyer sees the
      // price, GST, AI limit and cancel terms first (#1380). This
      // anonymous route keeps only sandbox orders, so a locked price can
      // never sell here without those terms.
      if (live)
        reject(410, 'Plans are in the console. Sign in and create an agent.')
      const body = await input(request)
      if (
        !body ||
        Object.keys(body).some((k) => !['sku', 'turnstile_token'].includes(k))
      )
        reject(400, 'Only a catalogue selection is accepted')
      const product = catalogue(env).find((p) => p.sku === body.sku)
      if (!product) reject(400, 'Select an available product')
      await verifyHuman(request, env, body.turnstile_token)
      // Admit a valid price once; recovery must replay the immutable order
      // even if the price is later archived after a successful, unseen effect.
      const price = await stripe.prices.retrieve(product!.price_id)
      if (
        price.livemode !== live ||
        !price.active ||
        price.type !== 'recurring' ||
        !shownPrice(product!, price)
      )
        reject(503, 'Subscription price unavailable')
      const id = crypto.randomUUID()
      const secret = Array.from(
        crypto.getRandomValues(new Uint8Array(32)),
        (b) => b.toString(16).padStart(2, '0')
      ).join('')
      await db
        .prepare(
          'INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .bind(
          id,
          await hash(secret),
          product!.sku,
          product!.price_id,
          Date.now(),
          env.CHECKOUT_ORIGIN!
        )
        .run()
      const response = json({ order_id: id }, 201)
      response.headers.set(
        'set-cookie',
        '__Host-checkout=' +
          id +
          '.' +
          secret +
          '; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000'
      )
      return response
    }
    if (path === '/checkout/session') {
      const session = await createSession(await owner(request, db), env)
      if (
        !session.url ||
        new URL(session.url).origin !== 'https://checkout.stripe.com'
      )
        reject(409, 'Checkout is closed. Check payment status.')
      return json({ url: session.url })
    }
    return json({ error: 'Not found' }, 404)
  } catch (error) {
    if (error instanceof Rejection)
      return json({ error: error.message }, error.status)
    // Never echo Stripe errors, tokens, payloads or customer data.
    return json({ error: 'Checkout unavailable. Retry this order later.' }, 503)
  }
}

// A subscription made outside the console (a hand-made Stripe price), read
// for a staff adoption (routes/adoptions.ts). Read only: the console key
// cannot write a subscription, so the link in Stripe (the subscription's
// metadata order_id, the price's metadata sku) is a dashboard step, and the
// order runner still checks both before it builds.
export type OutsideSubscription = {
  id: string
  livemode: boolean
  active: boolean
  paid: boolean
  priceId: string
  quantity: number | null
  items: number
  orderId: string | null
}
export async function readSubscription(
  env: CheckoutEnv,
  id: string
): Promise<OutsideSubscription> {
  const { stripe, live } = configured(env)
  if (!/^sub_[A-Za-z0-9]{8,64}$/.test(id)) reject(400, 'Give a subscription ID')
  let sub: Stripe.Subscription
  try {
    sub = await stripe.subscriptions.retrieve(id, {
      expand: ['latest_invoice'],
    })
  } catch {
    return reject(404, 'Subscription not found')
  }
  if (sub.livemode !== live)
    reject(400, 'The subscription is in the other Stripe mode')
  const invoice =
    typeof sub.latest_invoice === 'object' ? sub.latest_invoice : null
  const item = sub.items.data[0]
  return {
    id: sub.id,
    livemode: sub.livemode,
    active: sub.status === 'active',
    paid: invoice?.status === 'paid',
    priceId: item?.price.id ?? '',
    quantity: item?.quantity ?? null,
    items: sub.items.data.length,
    orderId: sub.metadata?.order_id ?? null,
  }
}

// Orders bound to an account (account model Part 1, PR 1.5). The console
// route (routes/accounts.ts) checks that the caller is the account's Owner
// first; these functions trust only that check, never the queue.
export type AccountOrderInput = {
  // null for a first box: its account is made when the first invoice is
  // paid (openAccount below), named accountName.
  accountId: string | null
  accountName?: string
  uid: string
  sku: string
  agentName: string
  previousDefaultAgentName?: string
  requestId: string
}

// The public key is non-secret, but must be deliberately placed for this account.
function publishableKey(env: CheckoutEnv) {
  const live = keyMode(env.STRIPE_SECRET_KEY)
  const key = env.STRIPE_PUBLISHABLE_KEY || ''
  if (
    live === null ||
    !new RegExp('^pk_' + (live ? 'live' : 'test') + '_[A-Za-z0-9]+$').test(key)
  )
    reject(503, 'Embedded checkout is not configured')
  return key
}
async function buyerLimit(env: CheckoutEnv, uid: string) {
  if (!env.CHECKOUT_LIMITER) reject(503, 'Checkout protection unavailable')
  if (
    !(await env.CHECKOUT_LIMITER!.limit({ key: await hash('uid:' + uid) }))
      .success
  )
    reject(429, 'Too many requests. Try again later.')
}
export async function createAccountOrder(
  env: CheckoutEnv,
  input: AccountOrderInput,
  email = ''
): Promise<{ order_id: string }> {
  const test = input.sku === TEST_OFFER
  const g = test ? await permittedTest(env, input.accountId, email) : undefined
  if (test && !g) return reject(403, 'Test purchase unavailable')
  if (g) env = isolated(env, g)
  const { db, stripe, live } = configured(env)
  if (!test) publishableKey(env)
  await buyerLimit(env, input.uid)
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      input.requestId || ''
    )
  )
    reject(400, 'A purchase request ID is required')
  const scope = input.accountId || 'first'
  const selectionFor = (name: string) =>
    JSON.stringify([scope, input.sku, name, input.accountName ?? null])
  const selection = selectionFor(input.agentName)
  const matches = (saved: Order) =>
    saved.selection === selection ||
    (input.previousDefaultAgentName !== undefined &&
      saved.selection === selectionFor(input.previousDefaultAgentName))
  const find = () =>
    db
      .prepare(
        'SELECT * FROM checkout_orders WHERE created_by = ? AND request_id = ?'
      )
      .bind(input.uid, input.requestId)
      .first<Order>()
  const existing = await find()
  if (existing) {
    if ((g && existing.id !== g.order) || !matches(existing))
      reject(409, 'Purchase request already used for another selection')
    return { order_id: existing.id }
  }
  const product = catalogue(env).find(
    (p) => p.sku === (test ? 'personal' : input.sku)
  )
  if (!product) reject(400, 'Select an available product')
  const coupon = await admit(env, db, live, product!, input.accountId)
  await requireGst(env, stripe, live, coupon)
  const price = await stripe.prices.retrieve(product!.price_id)
  if (
    price.livemode !== live ||
    !price.active ||
    price.type !== 'recurring' ||
    !shownPrice(product!, price)
  )
    reject(503, 'Subscription price unavailable')
  const id = g?.order ?? crypto.randomUUID()
  const tax = checkoutTax(env, 'exclusive')
  // Every provider-create parameter is fixed BEFORE any subscription effect.
  // Retries do not read a changed catalogue, grant, origin or tax configuration.
  // Version 3 (17 Nov 2026): Stripe's own full payment page, not
  // the embedded form of version 2. The buyer comes back to the order page
  // when done, or to the plan page on cancel. Version 2 orders keep their
  // embedded session.
  const back =
    env.CHECKOUT_ORIGIN! +
    '/purchase/' +
    id +
    (input.accountId ? '?account=' + input.accountId : '')
  const params: Stripe.Checkout.SessionCreateParams = {
    mode: 'subscription',
    ui_mode: 'hosted_page',
    line_items: [{ price: product!.price_id, quantity: 1, ...tax.line }],
    ...tax.session,
    client_reference_id: id,
    metadata: { order_id: id },
    subscription_data: { metadata: { order_id: id } },
    ...(coupon ? { discounts: [{ coupon }] } : {}),
    payment_method_collection: 'if_required',
    adaptive_pricing: { enabled: false },
    success_url: back,
    cancel_url:
      env.CHECKOUT_ORIGIN! + (input.accountId ? '/create-agent' : '/'),
  }
  await db
    .prepare(
      'INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin, account_id, created_by, agent_name, account_name, coupon, request_version, request_params, request_id, selection, request_livemode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 3, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
    )
    .bind(
      id,
      await hash(crypto.randomUUID()),
      product!.sku,
      product!.price_id,
      Date.now(),
      test ? 'sandbox-order' : env.CHECKOUT_ORIGIN!,
      input.accountId,
      input.uid,
      input.agentName,
      input.accountId ? null : (input.accountName ?? null),
      coupon,
      JSON.stringify(params),
      input.requestId,
      selection,
      Number(live)
    )
    .run()
  const saved = (await find())!
  if (!saved || (g && saved.id !== g.order) || !matches(saved))
    reject(409, 'Purchase request already used for another selection')
  return { order_id: saved.id }
}

export type OrderSession =
  | { state: 'embedded'; client_secret: string; publishable_key: string }
  | { state: 'hosted'; url: string }
  | { state: 'complete' | 'expired' }
// Only the exact first buyer OR a currently authorized account Owner may call.
// Never expose this response from the member-visible status endpoint.
export async function resumeAccountOrder(
  env: CheckoutEnv,
  uid: string,
  orderId: string,
  accountId?: string
): Promise<OrderSession> {
  const { db, stripe, live } = configured(env)
  await buyerLimit(env, uid)
  const order = await db
    .prepare(
      accountId
        ? 'SELECT * FROM checkout_orders WHERE id = ? AND account_id = ?'
        : 'SELECT * FROM checkout_orders WHERE id = ? AND created_by = ? AND account_name IS NOT NULL'
    )
    .bind(orderId, accountId || uid)
    .first<Order>()
  if (!order) reject(404, 'Order not found')
  const version = order!.request_version ?? 1
  // Version 2 is the embedded form; versions 1 and 3 are Stripe's own page.
  const embedded = version === 2
  // Historical NULL-session rows may already have a hosted effect. Their tax
  // snapshot is unknown: reconcile, never change their body, key or UI mode.
  if (version < 2 && !order!.session_id)
    reject(
      409,
      'Legacy checkout needs support reconciliation. Do not start another order.'
    )
  if (version >= 2) {
    if (embedded) publishableKey(env)
    if (order!.request_livemode !== Number(live))
      reject(409, 'Order mode changed. Contact support.')
  }
  const sessionId = order!.session_id || (await createSession(order!, env)).id
  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ['line_items'],
  })
  if (
    session.livemode !== live ||
    session.mode !== 'subscription' ||
    session.metadata?.order_id !== orderId ||
    session.line_items?.data.length !== 1 ||
    session.line_items.data[0].price?.id !== order!.price_id ||
    session.line_items.data[0].quantity !== 1
  )
    reject(502, 'Provider order mismatch')
  if (session.ui_mode !== (embedded ? 'embedded_page' : 'hosted_page'))
    reject(502, 'Provider presentation mismatch')
  if (session.status === 'complete') return { state: 'complete' }
  if (session.status === 'expired') return { state: 'expired' }
  if (session.status !== 'open') reject(502, 'Unexpected provider state')
  if (embedded) {
    if (session.ui_mode !== 'embedded_page' || !session.client_secret)
      reject(502, 'Provider presentation mismatch')
    return {
      state: 'embedded',
      client_secret: session.client_secret!,
      publishable_key: publishableKey(env),
    }
  }
  if (
    !session.url ||
    new URL(session.url).origin !== 'https://checkout.stripe.com'
  )
    reject(502, 'Provider presentation mismatch')
  return { state: 'hosted', url: session.url! }
}
async function setupStatus(db: ConsoleDb, orderId: string) {
  const row = await db
    .prepare('SELECT state FROM runner_orders WHERE order_id = ?')
    .bind(orderId)
    .first<{ state: string }>()
  return row?.state === 'built'
    ? 'ready'
    : row?.state === 'building'
      ? 'in_progress'
      : row?.state === 'halted'
        ? 'stopped'
        : 'pending'
}

export async function accountOrderStatus(
  env: CheckoutEnv,
  accountId: string,
  orderId: string
) {
  const { db, stripe, live } = configured(env)
  const order = await db
    .prepare('SELECT * FROM checkout_orders WHERE id = ? AND account_id = ?')
    .bind(orderId, accountId)
    .first<Order>()
  if (!order) reject(404, 'Order not found')
  return {
    ...(await status(order!, stripe, live)),
    setup: await setupStatus(db, orderId),
  }
}

// A first box's order, read by its buyer. account_id is set once the first
// invoice is paid and the account is made.
export async function firstBoxStatus(
  env: CheckoutEnv,
  uid: string,
  orderId: string
) {
  const { db, stripe, live } = configured(env)
  const order = await db
    .prepare('SELECT * FROM checkout_orders WHERE id = ? AND created_by = ?')
    .bind(orderId, uid)
    .first<Order>()
  if (!order) reject(404, 'Order not found')
  return {
    ...(await status(order!, stripe, live)),
    account_id: order!.account_id,
    // A safe route hint for old /?order= returns, not payment authority.
    purchase_account: order!.account_name ? null : order!.account_id,
    setup: await setupStatus(db, orderId),
  }
}

// The plan list amount is the amount Stripe charges, or no order starts.
function shownPrice(product: Product, price: Stripe.Price) {
  return (
    product.price_aud_month == null ||
    (price.currency === 'aud' &&
      price.unit_amount === Math.round(product.price_aud_month * 100))
  )
}

export async function accountProducts(
  env: CheckoutEnv,
  accountId: string | null = null
): Promise<Offer[]> {
  const { db, live } = configured(env)
  const automatic = stripeTax(env)
  const gst = automatic || gstRates(env) ? 10 : 0
  const cancel = /^bpc_[A-Za-z0-9]{1,64}$/.test(env.PORTAL_CONFIGURATION || '')
  // The same rule as admit(): live, a draft price sells only with a grant.
  const granted = new Set<string>()
  if (live && accountId) {
    const known = coupons(env)
    const { results } = await db
      .prepare('SELECT sku, promotion FROM account_grants WHERE account_id = ?')
      .bind(accountId)
      .all<{ sku: string; promotion: string }>()
    for (const g of results ?? [])
      if (known[g.promotion]?.products.includes(g.sku)) granted.add(g.sku)
  }
  return catalogue(env).map((p) => ({
    sku: p.sku,
    label: p.label,
    ...(p.price_aud_month != null
      ? {
          price_aud_month: p.price_aud_month,
          gst_percent: gst,
          ...(gst && automatic ? { gst_australia_only: true } : {}),
        }
      : {}),
    ...(p.summary ? { summary: p.summary } : {}),
    ...(p.router_budget_aud_month != null ? { ai_allowance: true } : {}),
    cancel_anytime: cancel,
    on_sale: !live || p.price_state === 'locked' || granted.has(p.sku),
  }))
}
