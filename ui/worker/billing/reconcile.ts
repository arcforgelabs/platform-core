import type Stripe from 'stripe'
import type { ConsoleDb } from '../db'

type Order = {
  id: string
  price_id: string
  session_id: string | null
  paid_at: number | null
  request_livemode: number | null
}

export type Pilot = { accountId: string; customer: string; live: boolean }

export function pilotFor(accountId: string, setting?: string): Pilot | null {
  // Exactly one independently checked mapping. No customer selection by email,
  // by the first order, or by a request parameter.
  const match =
    /^(test|live):(c[0-9a-hjkmnp-tv-z]{5}):(cus_[A-Za-z0-9]+)$/.exec(
      setting ?? ''
    )
  if (!match || match[2] !== accountId) return null
  return { accountId, customer: match[3], live: match[1] === 'live' }
}

export function idOf(value: string | { id: string } | null | undefined) {
  return typeof value === 'string' ? value : value?.id
}

export function singlePrice(invoice: Stripe.Invoice, price: string) {
  const line = invoice.lines.data[0]
  if (
    invoice.lines.has_more ||
    invoice.lines.data.length !== 1 ||
    line.livemode !== invoice.livemode ||
    line.currency !== invoice.currency ||
    line.quantity !== 1 ||
    idOf(line.pricing?.price_details?.price) !== price
  )
    return null
  return line
}

export type LegacyReader = {
  session(id: string): Promise<Stripe.Checkout.Session>
  subscription(id: string): Promise<Stripe.Subscription>
}

// Latest paid service intervals only. This is a shadow inventory, never
// permission to replace a collector or to infer a renewal from a period end.
export async function reconcile(
  db: ConsoleDb,
  pilot: Pilot,
  reader: LegacyReader,
  subscriptions?: Map<string, string>
) {
  const { accountId, customer, live } = pilot
  const { results } = await db
    .prepare(
      "SELECT id, price_id, session_id, paid_at, request_livemode FROM checkout_orders WHERE account_id = ? AND NOT (origin = 'sandbox-order' AND COALESCE(request_livemode, 1) = 0) ORDER BY id LIMIT 21"
    )
    .bind(accountId)
    .all<Order>()
  const hold = (reason: string) => ({ state: 'review', reason })
  if (!results.length) return hold('no_orders')
  if (results.length > 20) return hold('inventory_limit')
  const invoices = new Set<string>()
  const periods = []
  let paidMinor = 0
  let creditMinor = 0
  let currency: string | undefined
  for (const order of results) {
    if (
      !order.paid_at ||
      !order.session_id ||
      (order.request_livemode !== null &&
        order.request_livemode !== Number(live))
    )
      return hold('uncertain_order')
    const session = await reader.session(order.session_id)
    const subId = idOf(session.subscription)
    if (
      !subId ||
      session.id !== order.session_id ||
      session.livemode !== live ||
      session.mode !== 'subscription' ||
      session.status !== 'complete' ||
      session.metadata?.order_id !== order.id ||
      idOf(session.customer) !== customer
    )
      return hold('ownership')
    const sub = await reader.subscription(subId)
    const item = sub.items.data[0]
    if (
      sub.id !== subId ||
      sub.livemode !== live ||
      idOf(sub.customer) !== customer ||
      sub.metadata.order_id !== order.id ||
      sub.status !== 'active' ||
      sub.cancel_at_period_end ||
      sub.cancel_at ||
      sub.schedule ||
      sub.pause_collection ||
      sub.pending_update ||
      sub.items.has_more ||
      sub.items.data.length !== 1 ||
      item.price.id !== order.price_id ||
      item.quantity !== 1
    )
      return hold('subscription')
    const invoice = sub.latest_invoice
    if (
      !invoice ||
      typeof invoice === 'string' ||
      !invoice.id ||
      invoices.has(invoice.id) ||
      invoice.livemode !== live ||
      idOf(invoice.customer) !== customer ||
      idOf(invoice.parent?.subscription_details?.subscription) !== subId ||
      invoice.status !== 'paid' ||
      invoice.amount_remaining !== 0 ||
      invoice.amount_due !== invoice.amount_paid ||
      invoice.ending_balance === null ||
      !Number.isSafeInteger(invoice.starting_balance) ||
      !Number.isSafeInteger(invoice.ending_balance) ||
      invoice.starting_balance > invoice.ending_balance ||
      invoice.ending_balance > 0 ||
      !Number.isSafeInteger(invoice.total) ||
      invoice.total + invoice.starting_balance - invoice.ending_balance !==
        invoice.amount_paid ||
      invoice.post_payment_credit_notes_amount !== 0 ||
      !Number.isSafeInteger(invoice.amount_paid) ||
      invoice.amount_paid < 0 ||
      !/^[a-z]{3}$/.test(invoice.currency) ||
      (currency && currency !== invoice.currency)
    )
      return hold('invoice')
    const line = singlePrice(invoice, order.price_id)
    const details = line?.parent?.subscription_item_details
    if (
      !line ||
      !details ||
      details.proration ||
      details.subscription !== subId ||
      details.subscription_item !== item.id ||
      line.period.start >= line.period.end ||
      !Number.isSafeInteger(line.period.start * 1000) ||
      !Number.isSafeInteger(line.period.end * 1000)
    )
      return hold('coverage')
    subscriptions?.set(subId, order.id)
    invoices.add(invoice.id)
    currency = invoice.currency
    paidMinor += invoice.amount_paid
    const applied = invoice.ending_balance - invoice.starting_balance
    creditMinor += applied
    if (!Number.isSafeInteger(paidMinor) || !Number.isSafeInteger(creditMinor))
      return hold('amount')
    periods.push({
      orderId: order.id,
      from: line.period.start * 1000,
      paidThrough: line.period.end * 1000,
      paidMinor: invoice.amount_paid,
      creditAppliedMinor: applied,
    })
  }
  return {
    state: 'observed',
    accountId,
    currency: currency!.toUpperCase(),
    latestInvoicesPaidMinor: paidMinor,
    latestInvoicesCreditAppliedMinor: creditMinor,
    periods,
  }
}
