// Server-only adapter for a single prepaid cloud order. No default binding.
// Use a dedicated disposable store (0004 + credit-sandbox.sql), never the
// shared billing store. Only the authenticated Owner route supplies actor.
import Stripe from 'stripe'
import { addCommit } from '../credits'
import type { ConsoleDb } from '../db'
import { installation } from '../installation'
import { readSandboxProviders } from './credit-sandbox'
import { signedBody } from './receiver'

type Buyer = { account: string; uid: string }
export type Trial = Buyer &
  Parameters<typeof readSandboxProviders>[0] & {
    trialStore: ConsoleDb
    origin: string
    order: string
    price: string
    usageProduct: string
    signingSecret: string
    start: number
    expires: number
  }
type Row = Parameters<typeof addCommit>[3] & {
  created_by: string
  failed_at: number | null
}
const sku = 'payg-sandbox-20'
const config = {
  rate_card_id: installation.sandboxRateCard,
  credit_product_id: installation.sandboxCreditProduct,
  credit_type_id: installation.sandboxCreditType,
}
function check(value: unknown): asserts value {
  if (!value) throw Error('Prepaid sandbox unavailable')
}
function enabled(b: Trial) {
  const now = Date.now()
  check(
    b &&
      b.trialStore &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        b.usageProduct
      ) &&
      !Object.values(config).includes(b.usageProduct) &&
      /^c[0-9a-hjkmnp-tv-z]{5}$/.test(b.account) &&
      typeof b.uid === 'string' &&
      b.uid.trim() &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        b.order
      ) &&
      /^price_[a-zA-Z0-9]+$/.test(b.price) &&
      /^whsec_[a-zA-Z0-9]+$/.test(b.signingSecret) &&
      b.origin === 'https://platform.arcforge.au' &&
      Number.isSafeInteger(b.start) &&
      Number.isSafeInteger(b.expires) &&
      b.start <= now &&
      now < b.expires &&
      b.expires - b.start <= 3600000
  )
  return b.trialStore
}

export async function beginPayg(b: Trial, actor: Buyer) {
  const db = enabled(b)
  check(
    actor.account === b.account &&
      actor.uid === b.uid &&
      b.expires - Date.now() > 15 * 60000
  )
  const { stripe, metronome } = await readSandboxProviders(b)
  const savedRow = await db
    .prepare('SELECT * FROM credit_topups WHERE id=?')
    .bind(b.order)
    .first<Row>()
  if (savedRow?.session_id) {
    check(
      savedRow.account_id === b.account &&
        savedRow.created_by === b.uid &&
        savedRow.price_id === b.price &&
        savedRow.sku ===
          [sku, b.stripeAccount, b.usageProduct, b.expires].join(':') &&
        !savedRow.paid_at &&
        !savedRow.failed_at &&
        !savedRow.commit_id &&
        /^cs_test_[a-zA-Z0-9]+$/.test(savedRow.session_id)
    )
    const open = await stripe.checkout.sessions.retrieve(savedRow.session_id)
    check(
      open.id === savedRow.session_id &&
        open.status === 'open' &&
        open.payment_status === 'unpaid' &&
        open.livemode === false &&
        open.mode === 'payment' &&
        open.client_reference_id === b.order &&
        open.metadata?.topup_id === b.order &&
        open.metadata.account_id === b.account &&
        open.currency === 'aud' &&
        open.amount_total === 2000 &&
        open.url &&
        new URL(open.url).origin === 'https://checkout.stripe.com'
    )
    return open.url
  }
  check(b.expires - Date.now() >= 46 * 60000)
  const price = await stripe.prices.retrieve(b.price)
  check(
    price.active &&
      price.id === b.price &&
      price.livemode === false &&
      price.type === 'one_time' &&
      price.tax_behavior === 'inclusive' &&
      price.currency === 'aud' &&
      price.unit_amount === 2000
  )
  const lookup = await metronome(
    'GET',
    '/v1/customers?ingest_alias=' + b.account
  )
  const customers = lookup.data as {
    data?: unknown
    next_page?: unknown
  } | null
  check(
    lookup.status === 200 &&
      Array.isArray(customers?.data) &&
      !customers.data.length &&
      customers.next_page === null
  )
  enabled(b)
  // The same order can replay only the identical Checkout request during
  // the short idempotency window. Reserve the last 15 minutes for webhooks.
  const reservation = [sku, b.stripeAccount, b.usageProduct, b.expires].join(
    ':'
  )
  await db
    .prepare(
      'INSERT INTO credit_topups(id, account_id, created_by, sku, price_id, price_cents, commit_cents, created_at) VALUES (?, ?, ?, ?, ?, 2000, 0, ?) ON CONFLICT(id) DO NOTHING'
    )
    .bind(b.order, b.account, b.uid, reservation, b.price, Date.now())
    .run()
  const prior = await db
    .prepare('SELECT * FROM credit_topups WHERE id = ?')
    .bind(b.order)
    .first<Row>()
  check(
    prior &&
      prior.account_id === b.account &&
      prior.created_by === b.uid &&
      prior.sku === reservation &&
      prior.price_id === b.price &&
      prior.price_cents === 2000 &&
      prior.commit_cents === 0 &&
      prior.session_id === null &&
      prior.paid_at === null &&
      prior.failed_at === null &&
      prior.commit_id === null
  )
  const metadata = { topup_id: b.order, account_id: b.account }
  const session = await stripe.checkout.sessions.create(
    {
      mode: 'payment',
      client_reference_id: b.order,
      metadata,
      line_items: [{ price: b.price, quantity: 1 }],
      automatic_tax: { enabled: true },
      allowed_payment_method_types: ['card'],
      adaptive_pricing: { enabled: false },
      payment_intent_data: { metadata },
      expires_at: Math.floor(b.expires / 1000) - 900,
      success_url: b.origin + '/create-agent?account=' + b.account,
      cancel_url: b.origin + '/create-agent?account=' + b.account,
    },
    { idempotencyKey: 'payg-' + b.order }
  )
  check(
    session.livemode === false &&
      /^cs_test_[a-zA-Z0-9]+$/.test(session.id) &&
      session.url &&
      new URL(session.url).origin === 'https://checkout.stripe.com'
  )
  await db
    .prepare(
      'UPDATE credit_topups SET session_id = ? WHERE id = ? AND session_id IS NULL'
    )
    .bind(session.id, b.order)
    .run()
  const saved = await db
    .prepare('SELECT session_id FROM credit_topups WHERE id = ?')
    .bind(b.order)
    .first<Row>()
  check(saved?.session_id === session.id)
  return session.url
}

export async function receivePayg(
  b: Trial,
  request: Request,
  hasIntent: () => Promise<boolean>
) {
  const reply = (status: number) =>
    new Response(null, { status, headers: { 'cache-control': 'no-store' } })
  if (!b || request.url !== b.origin + '/webhooks/stripe/payg')
    return reply(404)
  try {
    const db = enabled(b)
    const body = await signedBody(request)
    if (body instanceof Response) return body
    let event: Stripe.Event
    try {
      event = await Stripe.webhooks.constructEventAsync(
        body.payload,
        body.signature,
        b.signingSecret,
        300,
        Stripe.createSubtleCryptoProvider()
      )
    } catch {
      return reply(400)
    }
    if (
      event.type !== 'checkout.session.completed' ||
      event.livemode !== false ||
      event.account
    )
      return reply(400)
    const hint = event.data.object
    if (
      hint.livemode !== false ||
      hint.mode !== 'payment' ||
      hint.object !== 'checkout.session' ||
      hint.metadata?.topup_id !== b.order ||
      hint.metadata.account_id !== b.account ||
      hint.client_reference_id !== b.order ||
      !/^cs_test_[a-zA-Z0-9]+$/.test(hint.id)
    )
      return reply(400)
    check(await hasIntent())
    const row = await db
      .prepare('SELECT * FROM credit_topups WHERE id = ?')
      .bind(b.order)
      .first<Row>()
    check(
      row &&
        row.session_id === hint.id &&
        row.account_id === b.account &&
        row.created_by === b.uid &&
        row.price_id === b.price &&
        row.price_cents === 2000 &&
        row.sku ===
          [sku, b.stripeAccount, b.usageProduct, b.expires].join(':') &&
        row.failed_at === null
    )
    if (row.commit_id) return reply(204)
    const { stripe, metronome } = await readSandboxProviders(b)
    const s = await stripe.checkout.sessions.retrieve(hint.id, {
      expand: ['line_items', 'payment_intent.latest_charge'],
    })
    const item = s.line_items?.data[0]
    const tax = s.total_details?.amount_tax
    const pi = s.payment_intent
    const charge = pi && typeof pi !== 'string' && pi.latest_charge
    check(
      s.id === hint.id &&
        s.livemode === false &&
        s.mode === 'payment' &&
        !s.subscription &&
        s.client_reference_id === b.order &&
        s.metadata?.topup_id === b.order &&
        s.metadata.account_id === b.account &&
        s.payment_status === 'paid' &&
        s.status === 'complete' &&
        s.currency === 'aud' &&
        s.amount_total === 2000 &&
        s.amount_subtotal === 2000 &&
        s.automatic_tax?.enabled === true &&
        s.automatic_tax.status === 'complete' &&
        s.total_details?.amount_discount === 0 &&
        s.total_details.amount_shipping === 0 &&
        tax != null &&
        Number.isSafeInteger(tax) &&
        tax >= 0 &&
        tax < 2000 &&
        s.line_items?.has_more === false &&
        s.line_items.data.length === 1 &&
        item?.quantity === 1 &&
        item.price?.id === b.price &&
        item.price.tax_behavior === 'inclusive' &&
        item.price.unit_amount === 2000 &&
        item.price.currency === 'aud' &&
        item.amount_total === 2000 &&
        item.amount_tax === tax &&
        pi &&
        typeof pi !== 'string' &&
        pi.livemode === false &&
        pi.status === 'succeeded' &&
        pi.currency === 'aud' &&
        pi.amount_received === 2000 &&
        pi.metadata.topup_id === b.order &&
        pi.metadata.account_id === b.account &&
        charge &&
        typeof charge !== 'string' &&
        charge.payment_intent === pi.id &&
        charge.livemode === false &&
        charge.paid === true &&
        charge.captured === true &&
        charge.amount_captured === 2000 &&
        charge.currency === 'aud' &&
        charge.refunded === false &&
        charge.amount_refunded === 0 &&
        charge.disputed === false
    )
    enabled(b)
    await db
      .prepare(
        'INSERT INTO credit_events(event_id, topup_id, type, received_at) VALUES (?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING'
      )
      .bind(event.id, b.order, event.type, Date.now())
      .run()
    await db
      .prepare(
        'UPDATE credit_topups SET paid_at = ?, commit_cents = ? WHERE id = ? AND paid_at IS NULL'
      )
      .bind(Date.now(), 2000 - tax, b.order)
      .run()
    const paid = await db
      .prepare('SELECT * FROM credit_topups WHERE id = ?')
      .bind(b.order)
      .first<Row>()
    check(paid && paid.paid_at && paid.commit_cents === 2000 - tax)
    if (!paid.commit_id)
      await addCommit(
        db,
        metronome,
        { ...config, usage_product_id: b.usageProduct },
        paid,
        paid.paid_at
      )
    return reply(204)
  } catch {
    return reply(503)
  }
}
