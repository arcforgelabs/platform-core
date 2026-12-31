// A legacy checkout has its own customer per computer. Never use that customer
// as an organisation identity or list all the customer's invoices.
import Stripe from 'stripe'
import { authorize, HttpError } from '../authz'
import { keyMode, orderPlan, type CheckoutEnv } from '../checkout'
import { json, type Route } from '../routes/context'
import { idOf, pilotFor } from './reconcile'

type Order = {
  id: string
  sku: string
  price_id: string
  agent_name: string | null
  session_id: string | null
}
type Read = (sessionId: string) => Promise<Stripe.Checkout.Session>

function readSession(env: CheckoutEnv): Read | null {
  if (keyMode(env.STRIPE_SECRET_KEY) !== true) return null
  const stripe = new Stripe(env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 8000,
  })
  return (id) =>
    stripe.checkout.sessions.retrieve(id, {
      expand: ['subscription.latest_invoice'],
    })
}

function timestamp(seconds: number | null | undefined) {
  return seconds &&
    Number.isSafeInteger(seconds) &&
    seconds > 0 &&
    seconds < 8640000000000
    ? seconds * 1000
    : null
}

async function details(order: Order, read: Read) {
  if (!order.session_id) return null
  const session = await read(order.session_id)
  const customer = idOf(session.customer)
  const sub = session.subscription
  if (
    !session.livemode ||
    session.id !== order.session_id ||
    session.status !== 'complete' ||
    session.mode !== 'subscription' ||
    session.metadata?.order_id !== order.id ||
    !customer ||
    !sub ||
    typeof sub === 'string' ||
    !sub.livemode ||
    !sub.id ||
    idOf(sub.customer) !== customer ||
    sub.metadata.order_id !== order.id ||
    sub.items.has_more ||
    sub.items.data.length !== 1
  )
    return null
  const item = sub.items.data[0]
  if (
    item.quantity !== 1 ||
    item.price.id !== order.price_id ||
    !item.price.livemode
  )
    return null
  const invoice = sub.latest_invoice
  const parent =
    typeof invoice === 'object' ? invoice?.parent?.subscription_details : null
  const issued =
    typeof invoice === 'object' && invoice
      ? timestamp(invoice.status_transitions?.finalized_at ?? invoice.created)
      : null
  const latest =
    invoice &&
    typeof invoice !== 'string' &&
    invoice.id &&
    invoice.livemode &&
    issued &&
    idOf(invoice.customer) === customer &&
    idOf(parent?.subscription) === sub.id &&
    parent?.metadata?.order_id === order.id &&
    invoice.status &&
    ['paid', 'open', 'void', 'uncollectible'].includes(invoice.status) &&
    invoice.currency === 'aud' &&
    Number.isSafeInteger(invoice.total)
      ? {
          reference: invoice.number,
          issued,
          status: invoice.status,
          totalAudMinor: invoice.total,
        }
      : null
  // The current service period is not a quote or a promised charge date.
  const periodEnd = timestamp(item.current_period_end)
  // A later cancellation can still allow intervening renewals.
  const cancellation = timestamp(sub.cancel_at)
  const renewal =
    sub.status === 'canceled' ||
    sub.cancel_at_period_end ||
    (cancellation && periodEnd && cancellation <= periodEnd)
      ? 'off'
      : sub.status === 'active' &&
          sub.cancel_at == null &&
          !sub.schedule &&
          !sub.pause_collection &&
          !sub.pending_update &&
          periodEnd &&
          periodEnd > Date.now()
        ? 'on'
        : 'unknown'
  return {
    renewal,
    periodEnd: sub.status === 'active' ? periodEnd : null,
    latest,
  }
}

export function computerBillingRoute(
  source: (env: CheckoutEnv) => Read | null = readSession,
  portalEnabled: (env: CheckoutEnv) => boolean = () => false
): Route {
  return async (request, ctx) => {
    const m =
      /^\/api\/accounts\/(c[0-9a-hjkmnp-tv-z]{5})\/billing\/computers$/.exec(
        ctx.url.pathname
      )
    if (!m) return null
    if (request.method !== 'GET')
      return json({ error: 'method not allowed' }, 405)
    const accountId = m[1]
    if (
      !ctx.dir ||
      !ctx.data ||
      ctx.url.search ||
      pilotFor(accountId, ctx.checkout?.BILLING_SHADOW)
    )
      throw new HttpError(404, 'not found')
    await authorize(ctx.dir, ctx.identity, accountId, 'billing.manage')
    const db = await ctx.data.forAccount(accountId)
    const { results } = await db
      .prepare(
        'SELECT id, sku, price_id, agent_name, session_id FROM checkout_orders WHERE account_id = ? AND paid_at IS NOT NULL AND COALESCE(request_livemode, 1) <> 0 ORDER BY paid_at DESC, id LIMIT 6'
      )
      .bind(accountId)
      .all<Order>()
    // Bound the provider fan-out to five reads, even for large accounts.
    const read = ctx.checkout ? source(ctx.checkout) : null
    const orders = await Promise.all(
      results.slice(0, 5).map(async (order) => ({
        name: order.agent_name,
        plan: orderPlan(ctx.checkout ?? {}, order.sku, order.price_id),
        details: read ? await details(order, read).catch(() => null) : null,
      }))
    )
    await authorize(ctx.dir, ctx.identity, accountId, 'billing.manage')
    return json({
      accountId,
      orders,
      more: results.length > orders.length,
      portalAvailable: Boolean(
        ctx.checkout &&
        results.some((row) => row.session_id) &&
        portalEnabled(ctx.checkout)
      ),
    })
  }
}
