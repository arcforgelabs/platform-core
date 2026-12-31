import type Stripe from 'stripe'
import { minimumCredits } from './credit-quote'
import type { Pilot } from './reconcile'

// Offline policy only. All inputs come from verified server records, never
// request bodies. Money is AUD cents and rates are basis points.
type Purchase = Pilot & {
  kind: 'credit_purchase'
  currency: 'aud'
  paymentStatus: 'paid'
  topup: string
  session: string
  payment: string
  face: number
  fee: number
  tax: number
  total: number
  // Cumulative, disjoint face allocations from the latest provider snapshot.
  refunded: number
  lost: number
  disputed: number
}

type Account = Pilot & {
  complete: boolean
  paid: readonly Purchase[]
  subscription?: Pilot & {
    id: string
    status: string
    paidUntil: number
    bps: number
  }
  deal?: {
    accountId: string
    id: string
    from: number
    until: number
    bps: number
  }
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Review account credit evidence')
}

function cents(n: number) {
  check(Number.isSafeInteger(n) && n >= 0)
  return n
}

function rate(bps: number) {
  check(cents(bps) <= 10000)
  return bps
}

function match(a: Pilot, b: Pilot) {
  check(
    a.accountId &&
      a.customer &&
      typeof a.live === 'boolean' &&
      a.accountId === b.accountId &&
      a.customer === b.customer &&
      a.live === b.live
  )
}

function net(p: Purchase) {
  check(
    p.kind === 'credit_purchase' &&
      p.currency === 'aud' &&
      p.paymentStatus === 'paid' &&
      cents(p.face) > 0 &&
      cents(p.total) === p.face + cents(p.fee) + cents(p.tax)
  )
  return cents(p.face - cents(p.refunded) - cents(p.lost) - cents(p.disputed))
}

function lifetime(a: Account) {
  check(a.complete === true)
  match(a, a)
  const seen = new Map<string, Purchase>()
  const sessions = new Set<string>()
  const payments = new Set<string>()
  let total = 0
  for (const p of a.paid) {
    match(a, p)
    const amount = net(p)
    const previous = seen.get(p.topup)
    if (previous) {
      for (const key of [
        'session',
        'payment',
        'face',
        'fee',
        'tax',
        'total',
        'refunded',
        'lost',
        'disputed',
      ] as const)
        check(previous[key] === p[key])
      continue
    }
    check(
      p.topup &&
        p.session &&
        p.payment &&
        !sessions.has(p.session) &&
        !payments.has(p.payment)
    )
    seen.set(p.topup, p)
    sessions.add(p.session)
    payments.add(p.payment)
    total = cents(total + amount)
  }
  return total
}

export function quoteAccount(
  a: Account,
  topup: string,
  face: number,
  now: number
) {
  check(
    topup &&
      !a.paid.some((p) => p.topup === topup) &&
      cents(now) > 0 &&
      cents(face) >= minimumCredits &&
      face <= 99999999
  )
  const prior = lifetime(a)
  const volume = cents(prior + face)
  let cap = 10000
  const sub = a.subscription
  if (sub) match(a, sub)
  const perk =
    sub?.status === 'active' && cents(sub.paidUntil) > now ? sub : undefined
  if (perk) {
    check(perk.id)
    cap = rate(perk.bps)
  }
  const d = a.deal
  if (d)
    check(d.id && d.accountId === a.accountId && cents(d.from) < cents(d.until))
  const deal = d && d.from <= now && now < d.until ? d : undefined
  if (deal) cap = Math.min(cap, rate(deal.bps))
  // Each band starts at its inclusive lower bound. Allocate rounded
  // differences so the internal portions sum to one rounded service fee.
  const lines = []
  let weighted = 0
  let fee = 0
  for (const [start, end, tier] of [
    [0, 10000, 3000],
    [10000, 100000, 2500],
    [100000, 10000000, 2000],
    [10000000, Infinity, 1500],
  ]) {
    const part = Math.min(volume, end) - Math.max(prior, start)
    if (part <= 0) continue
    const bps = Math.min(tier, cap)
    weighted += part * bps
    const rounded = Math.round(weighted / 10000)
    lines.push(Object.freeze({ face: part, tier, bps, fee: rounded - fee }))
    fee = rounded
  }
  check(face + fee <= 99999999)
  return Object.freeze({
    version: 1,
    accountId: a.accountId,
    customer: a.customer,
    live: a.live,
    topup,
    now,
    prior,
    face,
    lines: Object.freeze(lines),
    subscription: perk?.id,
    perkBps: perk?.bps,
    deal: deal?.id,
    dealBps: deal?.bps,
    fee,
    subtotal: face + fee,
  })
}

// A verified complete, paid, AUD Checkout with exclusive tax and exact lines.
// Session ID comes from the stored binding. Never reprice at settlement.
export function reconcilePurchase(
  q: ReturnType<typeof quoteAccount>,
  session: string,
  p: Purchase
) {
  match(q, p)
  check(
    session &&
      p.session === session &&
      p.payment &&
      p.topup === q.topup &&
      p.face === q.face &&
      p.fee === q.fee &&
      p.total <= 99999999
  )
  const eligible = net(p)
  return {
    eligible,
    originalFace: q.face,
    reviewAdjustment: eligible !== q.face,
  }
}

type Contract = {
  accountId: string
  customerId: string
  contractId: string
  product: string
  creditType: string
}
type Commit = Contract & {
  id: string
  name: string
  type: string
  amountCents: number
  invoiced: boolean
}

// Compare the original access schedule, never remaining spendable balance.
export function verifyGrant(
  q: ReturnType<typeof quoteAccount>,
  pin: Contract,
  commits: readonly Commit[]
) {
  const matches = commits.filter((c) => c.name === 'Top-up ' + q.topup)
  check(matches.length === 1 && pin.accountId === q.accountId)
  const c = matches[0]
  for (const key of [
    'accountId',
    'customerId',
    'contractId',
    'product',
    'creditType',
  ] as const)
    check(pin[key] && c[key] === pin[key])
  check(
    c.id &&
      c.type === 'PREPAID' &&
      c.invoiced === false &&
      c.amountCents === q.face
  )
  return c.id
}

// Use the existing tax-coded products. Names are catalogue configuration.
// Never expose contract IDs, subscription IDs or internal allocations.
export function creditCheckoutDetails(
  q: ReturnType<typeof quoteAccount>,
  creditProduct: string,
  feeProduct: string
) {
  check(creditProduct && feeProduct && creditProduct !== feeProduct)
  const reasons = new Set<string>()
  for (const part of q.lines) {
    if (part.bps >= 3000) continue
    if (part.bps === part.tier) reasons.add('Lifetime purchase discount')
    else if (part.bps === q.perkBps) reasons.add('Subscription discount')
    else reasons.add('Negotiated rate')
  }
  const saved = Math.round((q.face * 3000) / 10000) - q.fee
  const message =
    reasons.size === 0
      ? 'Standard credit purchase fee of 30%.'
      : saved === 0
        ? [...reasons].join(' + ') + ' applied before rounding.'
        : `${[...reasons].join(' + ')}. You saved A$${(saved / 100).toFixed(2)} on the standard 30% fee.`
  const item = (product: string, unit_amount: number) => ({
    quantity: 1,
    price_data: {
      product,
      unit_amount,
      currency: 'aud',
      tax_behavior: 'exclusive' as const,
    },
  })
  return {
    line_items: [
      item(creditProduct, q.face),
      ...(q.fee ? [item(feeProduct, q.fee)] : []),
    ],
    custom_text: { submit: { message } },
    invoice_creation: { enabled: true, invoice_data: { description: message } },
    automatic_tax: { enabled: true },
  } satisfies Stripe.Checkout.SessionCreateParams
}
