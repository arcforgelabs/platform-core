import { pilotFor } from './reconcile'

// Read-only comparison of independently collected sandbox evidence. Amounts
// are already rated and rounded by the source ledger, never UI estimates.
// Every service interval is half-open, in UTC epoch milliseconds.
type Resource = {
  kind: 'computer' | 'backup' | 'plan'
  resourceId: string
  priceId: string
}
type Legacy = Resource & {
  accountId: string
  customer: string
  subscription: string
  orderId: string
  from: number
  currency: string
  paidThrough: number
  paidLineId: string
  renewalStoppedAt: number | null
  state: 'paid' | 'uncertain' | 'disputed' | 'cancelled'
  scheduleItemId: string
  ratedFrom: number
  ratedUntil: number
  replacementMinor: number
}
type Meter = {
  accountId: string
  eventId: string
  serviceAt: number
  amountMinor: number
  state: 'rated' | 'external' | 'pending'
}
type Draft = {
  accountId: string
  customer: string
  currency: string
  subscription: string
  issuer: 'stripe'
  lines: (Resource & {
    renewalItemId: string | null
    from: number
    until: number
    amountMinor: number
  })[]
  tokensMinor: number
  creditsMinor: number
  taxMinor: number
  totalMinor: number
  balanceMinor: number
  watermark: string
}
export type MigrationEvidence = {
  accountId: string
  currency: string
  live: boolean
  revision: string
  validUntil: number
  from: number
  until: number
  verifiedCustomers: { accountId: string; customer: string }[]
  // Independent active resource inventory and next cycle from the account ledger.
  inventory: {
    accountId: string
    from: number
    until: number
    resources: Resource[]
  }
  legacy: Legacy[]
  usage: Meter[]
  prepaidMinor: number
  appliedMinor: number
  taxMinor: number
  watermark: string
  pendingInvoices: number
  consentVerified: boolean
  targetSubscription: string
  draft: Draft
}
const minor = (n: number) => Number.isSafeInteger(n) && n >= 0
const instant = (n: number) => Number.isSafeInteger(n) && n > 0
const key = (r: Resource) => JSON.stringify([r.kind, r.resourceId])
const hold = (reason: string) => ({ state: 'review' as const, reason })

// A match is evidence for review only. It never enables either collector.
export function compareMigration(
  setting: string | undefined,
  e: MigrationEvidence,
  now: number
) {
  const pilot = pilotFor(e.accountId, setting)
  const d = e.draft
  if (
    !pilot ||
    pilot.live ||
    e.live !== false ||
    d.accountId !== e.accountId ||
    d.customer !== pilot.customer ||
    !e.targetSubscription ||
    d.subscription !== e.targetSubscription ||
    d.issuer !== 'stripe' ||
    !e.revision ||
    !instant(now) ||
    !instant(e.validUntil) ||
    now >= e.validUntil ||
    !instant(e.from) ||
    !instant(e.until) ||
    e.from >= e.until ||
    !e.legacy.length ||
    !e.watermark ||
    d.watermark !== e.watermark ||
    e.pendingInvoices !== 0 ||
    e.consentVerified !== true
  )
    return hold('unverified')
  const customers = new Set<string>()
  for (const row of e.verifiedCustomers) {
    if (
      row.accountId !== e.accountId ||
      !row.customer ||
      customers.has(row.customer)
    )
      return hold('ownership')
    customers.add(row.customer)
  }
  if (!customers.has(pilot.customer)) return hold('ownership')
  if (
    !/^[A-Z]{3}$/.test(e.currency) ||
    d.currency !== e.currency ||
    ![
      e.prepaidMinor,
      e.appliedMinor,
      e.taxMinor,
      d.balanceMinor,
      d.creditsMinor,
      d.taxMinor,
      d.tokensMinor,
      d.totalMinor,
    ].every(minor) ||
    e.appliedMinor > e.prepaidMinor ||
    e.prepaidMinor - e.appliedMinor !== d.balanceMinor ||
    e.appliedMinor !== d.creditsMinor ||
    e.taxMinor !== d.taxMinor
  )
    return hold('balance')
  const inventory = e.inventory
  if (
    !inventory ||
    inventory.accountId !== e.accountId ||
    inventory.from !== e.from ||
    inventory.until !== e.until
  )
    return hold('cycle')
  const resources = new Map(inventory.resources.map((r) => [key(r), r.priceId]))
  if (
    resources.size !== inventory.resources.length ||
    resources.size !== e.legacy.length
  )
    return hold('inventory')
  const items = new Set<string>()
  const charges = new Map<string, Legacy>()
  const paid = new Set<string>()
  const subscriptions = new Map<string, string>()
  let plan = false
  let gross = 0
  for (const line of e.legacy) {
    if (
      !line.scheduleItemId ||
      items.has(line.scheduleItemId) ||
      resources.get(key(line)) !== line.priceId ||
      line.ratedFrom !== line.paidThrough ||
      line.ratedUntil !== e.until ||
      line.accountId !== e.accountId ||
      line.currency !== e.currency ||
      !customers.has(line.customer) ||
      !line.subscription ||
      !line.orderId ||
      !line.priceId ||
      !line.resourceId ||
      !line.paidLineId ||
      !['plan', 'computer', 'backup'].includes(line.kind) ||
      line.state !== 'paid' ||
      !instant(line.from) ||
      line.from >= line.paidThrough ||
      !instant(line.paidThrough) ||
      line.from > e.from ||
      line.paidThrough < e.from ||
      !minor(line.replacementMinor)
    )
      return hold('coverage')
    if (
      subscriptions.has(line.subscription) &&
      subscriptions.get(line.subscription) !== line.customer
    )
      return hold('ownership')
    subscriptions.set(line.subscription, line.customer)
    if (
      paid.has(line.paidLineId) ||
      charges.has(key(line)) ||
      (line.kind === 'plan' && plan)
    )
      return hold('overlap')
    if (line.kind === 'plan') plan = true
    items.add(line.scheduleItemId)
    paid.add(line.paidLineId)
    if (line.subscription === d.subscription) {
      if (line.customer !== pilot.customer || line.renewalStoppedAt !== null)
        return hold('canonical')
    } else if (
      line.renewalStoppedAt === null ||
      !instant(line.renewalStoppedAt) ||
      line.renewalStoppedAt > now ||
      line.renewalStoppedAt > line.paidThrough
    ) {
      return hold('renewal')
    }
    charges.set(key(line), line)
  }
  const billed = new Set<string>()
  for (const line of d.lines) {
    const original = charges.get(key(line))
    if (
      !original ||
      // Canonical items renew in place. An extra line for the same period
      // is never a substitute for the provider's existing scheduled renewal.
      line.renewalItemId !==
        (original.subscription === d.subscription
          ? original.scheduleItemId
          : null) ||
      billed.has(key(line)) ||
      line.from !== original.paidThrough ||
      line.until !== e.until ||
      line.from >= line.until ||
      line.priceId !== original.priceId ||
      line.amountMinor !== original.replacementMinor
    )
      return hold('replacement')
    billed.add(key(line))
    gross += line.amountMinor
  }
  for (const [id, line] of charges) {
    if (line.paidThrough < e.until && !billed.has(id)) return hold('gap')
  }
  const seen = new Map<string, string>()
  let tokens = 0
  for (const event of e.usage) {
    if (
      event.accountId !== e.accountId ||
      !event.eventId ||
      !instant(event.serviceAt) ||
      event.serviceAt < e.from ||
      event.serviceAt >= e.until ||
      !minor(event.amountMinor) ||
      !['rated', 'external'].includes(event.state)
    )
      return hold('usage')
    const fingerprint = JSON.stringify([
      event.serviceAt,
      event.state,
      event.amountMinor,
    ])
    if (seen.has(event.eventId)) {
      if (seen.get(event.eventId) !== fingerprint) return hold('duplicate')
      continue
    }
    seen.set(event.eventId, fingerprint)
    if (event.state === 'rated') tokens += event.amountMinor
  }
  gross += tokens
  if (
    !minor(gross) ||
    tokens !== d.tokensMinor ||
    e.appliedMinor > gross ||
    gross - e.appliedMinor + e.taxMinor !== d.totalMinor
  )
    return hold('invoice')
  return {
    state: 'matched' as const,
    revision: e.revision,
    accountId: e.accountId,
    currency: e.currency,
    grossMinor: gross,
    tokensMinor: tokens,
    netMinor: d.totalMinor,
    creditRemainingMinor: d.balanceMinor,
    boundaries: e.legacy.map((l) => ({
      orderId: l.orderId,
      kind: l.kind,
      resourceId: l.resourceId,
      paidThrough: l.paidThrough,
    })),
  }
}
