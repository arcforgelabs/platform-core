import type Stripe from 'stripe'
import { creditLeftCents } from '../claw-day'
import type { ConsoleDb } from '../db'
import { json } from '../routes/context'
import type { profileReader } from './profile'
import { idOf, reconcile, type LegacyReader, type Pilot } from './reconcile'

export interface StatementReader
  extends LegacyReader, ReturnType<typeof profileReader> {
  invoices(
    customer: string,
    after?: string
  ): Promise<Stripe.ApiList<Stripe.Invoice>>
  invoice(id: string): Promise<Stripe.Invoice>
}

const reference = /^in_[a-zA-Z0-9_]{1,100}$/

// Resolve legacy ownership first. A customer can have other subscriptions,
// so the customer ID alone never authorizes an invoice.
export async function statement(
  db: ConsoleDb,
  pilot: Pilot,
  reader: StatementReader,
  url: URL,
  action?: string
) {
  const missing = () => json({ error: 'not found' }, 404)
  const after = url.searchParams.get('after') ?? undefined
  if (after !== undefined && !reference.test(after)) return missing()
  const subscriptions = new Map<string, string>()
  const inventory = await reconcile(db, pilot, reader, subscriptions)
  if (inventory.state !== 'observed') return json({ state: 'review' })
  function owned(invoice: Stripe.Invoice) {
    const parent = invoice.parent?.subscription_details
    const subscription = idOf(parent?.subscription)
    return (
      invoice.id &&
      reference.test(invoice.id) &&
      invoice.livemode === pilot.live &&
      idOf(invoice.customer) === pilot.customer &&
      subscription &&
      subscriptions.has(subscription) &&
      parent?.metadata?.order_id === subscriptions.get(subscription) &&
      ['paid', 'open', 'void', 'uncollectible'].includes(
        invoice.status ?? ''
      ) &&
      /^[a-z]{3}$/.test(invoice.currency) &&
      Number.isSafeInteger(invoice.total) &&
      Number.isSafeInteger(invoice.amount_paid) &&
      Number.isSafeInteger(invoice.created * 1000)
    )
  }
  const lookup = async (id: string) => {
    if (!reference.test(id)) return null
    const item = await reader.invoice(id).catch((error: unknown) => {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'resource_missing'
      )
        return null
      throw error
    })
    if (!item) return null
    return item.id === id && owned(item) ? item : null
  }
  if (action) {
    const item = await lookup(action)
    if (
      !item?.hosted_invoice_url ||
      !['paid', 'open'].includes(item.status ?? '')
    )
      return missing()
    const target = new URL(item.hosted_invoice_url)
    if (
      target.origin !== 'https://invoice.stripe.com' ||
      target.username ||
      target.password
    )
      return missing()
    return new Response(null, {
      status: 303,
      headers: {
        location: target.href,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    })
  }
  if (after && !(await lookup(after))) return missing()
  // Stripe also lists unrelated one-off invoices for this customer. Filter
  // before paging. Only an owned ID may leave the Worker as a cursor.
  const visible: Stripe.Invoice[] = []
  let cursor = after
  let complete = false
  for (let i = 0; i < 5 && visible.length <= 12; i++) {
    const page = await reader.invoices(pilot.customer, cursor)
    visible.push(...page.data.filter(owned))
    if (!page.has_more) {
      complete = true
      break
    }
    const last = page.data.at(-1)
    if (
      !last?.id ||
      last.id === cursor ||
      last.livemode !== pilot.live ||
      idOf(last.customer) !== pilot.customer
    )
      break
    cursor = last.id
  }
  const credit = await creditLeftCents(db, pilot.accountId, Date.now())
  if (!Number.isSafeInteger(credit)) return json({ state: 'review' })
  const profile = await reader.profile(pilot).catch(() => null)
  return json({
    ...inventory,
    profile,
    prepaidAudMinor: credit,
    invoices: visible.slice(0, 12).map((item) => ({
      id: item.id,
      reference: item.number,
      status: item.status,
      issuedAt: (item.status_transitions?.finalized_at ?? item.created) * 1000,
      currency: item.currency.toUpperCase(),
      totalMinor: item.total,
      paidMinor: item.amount_paid,
      hosted: Boolean(
        item.hosted_invoice_url && ['paid', 'open'].includes(item.status ?? '')
      ),
    })),
    nextCursor: visible.length > 12 ? visible[11].id : null,
    historyIncomplete: !complete && visible.length <= 12,
  })
}
