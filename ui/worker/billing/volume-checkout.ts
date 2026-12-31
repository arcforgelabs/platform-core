import type Stripe from 'stripe'
import { addCommit, type metronomeClient } from '../credits'
import type { ConsoleDb } from '../db'
import { quoteCredits, type CreditTier } from './credit-quote'

// Private operator configuration for a single-use sandbox. Never accept rates,
// products, tax, fees or the size of the grant from Checkout or a browser.
export type Volume = {
  tiers?: readonly CreditTier[]
  product: string
  service: string
}
type Context = {
  stripe: Stripe
  db: ConsoleDb
  metronome: ReturnType<typeof metronomeClient>
  config: Parameters<typeof addCommit>[2]
  accountId: string
  origin: string
  volume: Volume
}

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid sandbox credit purchase')
}

function purchase(c: Context, amount: number) {
  const { product, service, tiers } = c.volume
  requireMatch(
    /^prod_[a-zA-Z0-9]+$/.test(product) &&
      /^prod_[a-zA-Z0-9]+$/.test(service) &&
      product !== service
  )
  const quote = quoteCredits(amount, tiers)
  const items = [
    { product, unit_amount: quote.amount },
    { product: service, unit_amount: quote.fee },
  ]
  return { quote, items, sku: 'volume-v1-' + amount }
}

export async function startVolume(c: Context, amount: number) {
  const { quote, items, sku } = purchase(c, amount)
  const id = crypto.randomUUID()
  const metadata = { topup_id: id, account_id: c.accountId }
  // The single-use index reserves this run before the first Stripe write.
  await c.db
    .prepare(
      'INSERT INTO credit_topups(id, account_id, created_by, sku, price_id, price_cents, commit_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(
      id,
      c.accountId,
      'credit-sandbox',
      sku,
      c.volume.product,
      quote.subtotal,
      quote.credits,
      Date.now()
    )
    .run()
  const session = await c.stripe.checkout.sessions.create(
    {
      mode: 'payment',
      client_reference_id: id,
      metadata,
      payment_intent_data: { metadata },
      automatic_tax: { enabled: true },
      tax_id_collection: { enabled: true },
      billing_address_collection: 'required',
      invoice_creation: { enabled: true },
      adaptive_pricing: { enabled: false },
      line_items: items.map((item) => ({
        quantity: 1,
        price_data: { ...item, currency: 'aud', tax_behavior: 'exclusive' },
      })),
      success_url: c.origin + '/?topup=' + id,
      cancel_url: c.origin + '/?topup=' + id,
    },
    { idempotencyKey: 'topup-v1-' + id }
  )
  requireMatch(
    session.livemode === false &&
      session.id.startsWith('cs_test_') &&
      session.url &&
      new URL(session.url).origin === 'https://checkout.stripe.com'
  )
  await c.db
    .prepare('UPDATE credit_topups SET session_id = ? WHERE id = ?')
    .bind(session.id, id)
    .run()
  return { topup_id: id, url: session.url, quote }
}

export async function settleVolume(
  c: Context,
  event: Stripe.Event,
  id: string,
  sessionId: string
) {
  const row = await c.db
    .prepare('SELECT * FROM credit_topups WHERE id = ?')
    .bind(id)
    .first<Parameters<typeof addCommit>[3]>()
  requireMatch(
    row &&
      row.account_id === c.accountId &&
      row.session_id === sessionId &&
      row.price_id === c.volume.product
  )
  const { quote, items, sku } = purchase(
    c,
    Number(row.sku.slice('volume-v1-'.length))
  )
  requireMatch(
    row.sku === sku &&
      row.price_cents === quote.subtotal &&
      row.commit_cents === quote.credits
  )
  await c.db
    .prepare(
      'INSERT INTO credit_events(event_id, topup_id, type, received_at) VALUES (?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING'
    )
    .bind(event.id, id, event.type, Date.now())
    .run()
  if (row.commit_id) return
  const s = await c.stripe.checkout.sessions.retrieve(sessionId, {
    expand: ['line_items'],
  })
  requireMatch(
    s.id === sessionId &&
      s.livemode === false &&
      s.mode === 'payment' &&
      s.currency === 'aud' &&
      s.client_reference_id === id &&
      s.metadata?.topup_id === id &&
      s.metadata.account_id === c.accountId
  )
  if (
    event.type === 'checkout.session.async_payment_failed' ||
    s.payment_status !== 'paid'
  )
    return
  const lines = s.line_items
  const tax = s.total_details?.amount_tax
  requireMatch(
    s.status === 'complete' &&
      s.automatic_tax?.enabled &&
      s.automatic_tax.status === 'complete' &&
      lines?.has_more === false &&
      lines.data.length === 2 &&
      s.amount_subtotal === quote.subtotal &&
      tax != null &&
      Number.isSafeInteger(tax) &&
      tax >= 0 &&
      s.total_details?.amount_discount === 0 &&
      s.total_details.amount_shipping === 0 &&
      s.amount_total === quote.subtotal + tax
  )
  for (const item of items) {
    const line = lines.data.find((l) => l.price?.product === item.product)
    requireMatch(
      line?.quantity === 1 &&
        line.price?.tax_behavior === 'exclusive' &&
        line.price.currency === 'aud' &&
        line.price.unit_amount === item.unit_amount &&
        line.amount_subtotal === item.unit_amount &&
        line.amount_discount === 0 &&
        line.amount_tax >= 0 &&
        line.amount_total === item.unit_amount + line.amount_tax
    )
  }
  requireMatch(lines.data.reduce((a, l) => a + l.amount_tax, 0) === tax)
  // This is a single-use test. Only the first delivery can write to the
  // provider. An interrupted claim stays closed for operator reconciliation.
  const claim = await c.db
    .prepare(
      'UPDATE credit_topups SET paid_at = ? WHERE id = ? AND paid_at IS NULL AND commit_id IS NULL'
    )
    .bind(Date.now(), id)
    .run()
  const stored = await c.db
    .prepare('SELECT paid_at, commit_id FROM credit_topups WHERE id = ?')
    .bind(id)
    .first<{ paid_at: number; commit_id: string | null }>()
  if (stored?.commit_id) return
  requireMatch(
    claim.meta.changes === 1 && stored && Number.isSafeInteger(stored.paid_at)
  )
  await addCommit(c.db, c.metronome, c.config, row, stored.paid_at)
}
