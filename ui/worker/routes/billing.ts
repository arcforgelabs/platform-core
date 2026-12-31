// The Stripe customer portal for one paid box (16 Nov 2026).
//   POST /api/accounts/:id/billing/portal {order_id?} -> {url} (Owner)
// The portal changes the card, shows the invoices and cancels at the end of
// the paid month with a reason step (tofu/stripe). Each box is its own
// Checkout, so its own Stripe customer: with more than one paid box the
// Owner picks one (409 with the list). Only the Owner opens it
// (authz.ts: billing.manage); each session is an audit row.
import Stripe from 'stripe'
import { audit } from '../audit'
import { authorize, HttpError } from '../authz'
import { computerBillingRoute } from '../billing/computers'
import { devCredit, devAccount } from '../billing/dev-credit'
import { profileReader } from '../billing/profile'
import { pilotFor, reconcile, type LegacyReader } from '../billing/reconcile'
import { statement, type StatementReader } from '../billing/statement'
import { keyMode, type CheckoutEnv } from '../checkout'
import { json, type Route, type RouteContext } from './context'

const ACCOUNT_ID = /^c[0-9a-hjkmnp-tv-z]{5}$/
const CONFIGURATION = /^bpc_[A-Za-z0-9]{1,64}$/

export interface PortalPort {
  // The Stripe customer of one Checkout session, in this key's mode.
  customerOf(sessionId: string): Promise<string | null>
  open(customer: string, returnUrl: string): Promise<string>
}

export function portalFrom(env: CheckoutEnv): PortalPort | null {
  const live = keyMode(env.STRIPE_SECRET_KEY)
  if (
    live === null ||
    !CONFIGURATION.test(env.PORTAL_CONFIGURATION || '') ||
    !env.CHECKOUT_ORIGIN
  )
    return null
  const stripe = new Stripe(env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10000,
  })
  return {
    async customerOf(sessionId) {
      const session = await stripe.checkout.sessions.retrieve(sessionId)
      if (session.livemode !== live) return null
      return typeof session.customer === 'string'
        ? session.customer
        : (session.customer?.id ?? null)
    },
    async open(customer, returnUrl) {
      const portal = await stripe.billingPortal.sessions.create({
        customer,
        configuration: env.PORTAL_CONFIGURATION,
        return_url: returnUrl,
      })
      return portal.url
    },
  }
}

type Order = {
  id: string
  sku: string
  agent_name: string | null
  session_id: string
}

export function billingRoute(portal: (ctx: RouteContext) => PortalPort | null) {
  const route: Route = async (request, ctx) => {
    const m = /^\/api\/accounts\/([^/]+)\/billing\/portal$/.exec(
      ctx.url.pathname
    )
    if (!m) return null
    const accountId = m[1]
    if (!ACCOUNT_ID.test(accountId)) throw new HttpError(404, 'not found')
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405)
    if (!ctx.dir || !ctx.data) return json({ error: 'not connected' }, 404)
    await authorize(ctx.dir, ctx.identity, accountId, 'billing.manage')
    const port = portal(ctx)
    if (!port) return json({ error: 'Billing is not connected yet' }, 503)
    let input: unknown
    try {
      input = await request.json()
    } catch {
      input = {}
    }
    const keys = input && typeof input === 'object' ? Object.keys(input) : []
    const wanted = (input as { order_id?: unknown } | null)?.order_id
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      keys.some((k) => k !== 'order_id') ||
      (wanted !== undefined && typeof wanted !== 'string')
    )
      return json({ error: 'Only a box is accepted' }, 400)
    const db = await ctx.data.forAccount(accountId)
    const orders = (
      await db
        .prepare(
          'SELECT id, sku, agent_name, session_id FROM checkout_orders WHERE account_id = ? AND paid_at IS NOT NULL AND session_id IS NOT NULL AND COALESCE(request_livemode, 1) <> 0 ORDER BY paid_at'
        )
        .bind(accountId)
        .all<Order>()
    ).results
    if (!orders.length) return json({ error: 'No paid box yet' }, 404)
    const order =
      wanted !== undefined
        ? orders.find((o) => o.id === wanted)
        : orders.length === 1
          ? orders[0]
          : undefined
    if (!order) {
      if (wanted !== undefined) throw new HttpError(404, 'not found')
      return json(
        {
          error: 'Pick a box',
          boxes: orders.map((o) => ({
            order_id: o.id,
            sku: o.sku,
            name: o.agent_name,
          })),
        },
        409
      )
    }
    const customer = await port.customerOf(order.session_id)
    if (!customer) return json({ error: 'Billing is not connected yet' }, 503)
    const env = (ctx.checkout ?? {}) as CheckoutEnv
    const url = await port.open(customer, env.CHECKOUT_ORIGIN + '/billing')
    if (new URL(url).origin !== 'https://billing.stripe.com')
      return json({ error: 'Billing is not connected yet' }, 503)
    await audit(ctx, accountId, 'billing.portal', order.id)
    return json({ url })
  }
  return route
}

function legacyReader(env: CheckoutEnv, live: boolean): StatementReader | null {
  if (keyMode(env.STRIPE_SECRET_KEY) !== live) return null
  const stripe = new Stripe(env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10000,
  })
  return {
    ...profileReader(stripe, env),
    invoices: (customer, after) =>
      stripe.invoices.list({ customer, starting_after: after, limit: 50 }),
    invoice: (id) => stripe.invoices.retrieve(id),
    session: (id) => stripe.checkout.sessions.retrieve(id),
    subscription: (id) =>
      stripe.subscriptions.retrieve(id, { expand: ['latest_invoice'] }),
  }
}

export function shadowRoute(
  reader: (
    env: CheckoutEnv,
    live: boolean
  ) => LegacyReader | StatementReader | null = legacyReader
): Route {
  return async (request, ctx) => {
    const match =
      /^\/api\/accounts\/([^/]+)\/billing\/(portal|reconciliation|statement(?:\/(in_[a-zA-Z0-9_]+))?)$/.exec(
        ctx.url.pathname
      )
    if (!match) return null
    const portal = match[2] === 'portal'
    if (
      portal &&
      (!ctx.checkout?.BILLING_SANDBOX_PORTAL ||
        !pilotFor(match[1], ctx.checkout.BILLING_SHADOW))
    )
      return null
    if (!ctx.dir || !ACCOUNT_ID.test(match[1]))
      throw new HttpError(404, 'not found')
    await authorize(ctx.dir, ctx.identity, match[1], 'billing.manage')
    const env = ctx.checkout
    if (
      match[2] === 'statement' &&
      match[1] === devAccount &&
      env &&
      (env.DEV_CREDIT_DB !== undefined || env.DEV_CREDIT_SETTINGS !== undefined)
    ) {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      const pilot = devCredit(env)
      return pilot
        ? pilot.wallet.view(ctx.identity.uid, 'statement')
        : json({ error: 'Wallet unavailable' }, 503)
    }
    const pilot = pilotFor(match[1], env?.BILLING_SHADOW)
    if (!env || !pilot) throw new HttpError(404, 'not found')
    if (request.method !== (portal ? 'POST' : 'GET'))
      return json({ error: 'method not allowed' }, 405)
    const unavailable = () => json({ error: 'Billing unavailable' }, 503)
    try {
      const source = reader(env, pilot.live)
      if (!ctx.data || !source) return unavailable()
      if (portal) {
        if (pilot.live || !('openMethod' in source)) return unavailable()
        const text = await request.text()
        const body = text.trim() ? JSON.parse(text) : {}
        if (
          ctx.url.search ||
          !body ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          Object.keys(body).length
        )
          return json({ error: 'No selectors allowed' }, 400)
        const inventory = await reconcile(
          await ctx.data.forAccount(pilot.accountId),
          pilot,
          source
        )
        if (inventory.state !== 'observed') return unavailable()
        await authorize(
          ctx.dir,
          ctx.identity,
          pilot.accountId,
          'billing.manage'
        )
        const url = await source.openMethod(pilot)
        await audit(ctx, pilot.accountId, 'billing.portal', pilot.accountId)
        return json({ url })
      }
      if (match[2] !== 'reconciliation') {
        if (!('invoices' in source)) return unavailable()
        return await statement(
          await ctx.data.forAccount(pilot.accountId),
          pilot,
          source,
          ctx.url,
          match[3]
        )
      }
      return json(
        await reconcile(
          await ctx.data.forAccount(pilot.accountId),
          pilot,
          source
        )
      )
    } catch {
      return unavailable()
    }
  }
}
const shadow = shadowRoute()
const computers = computerBillingRoute(
  undefined,
  (env) => keyMode(env.STRIPE_SECRET_KEY) === true && !!portalFrom(env)
)

export const handleBilling: Route = async (request, ctx) =>
  (await shadow(request, ctx)) ??
  (await computers(request, ctx)) ??
  billingRoute((c) => portalFrom((c.checkout ?? {}) as CheckoutEnv))(
    request,
    ctx
  )
