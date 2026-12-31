import { type MigrationEvidence } from './migration'

export function rehearsalFixture() {
  const accountId = 'c00001'
  const customer = 'cus_a'
  const currency = 'AUD'
  const setting = 'test:c00001:cus_a'
  const from = Date.UTC(2026, 10, 1)
  const until = Date.UTC(2026, 11, 1)
  const cutoff = Date.UTC(2026, 10, 15)
  const base = {
    accountId,
    currency,
    customer,
    from: from - 86400000,
    state: 'paid' as const,
    renewalStoppedAt: from,
    ratedFrom: cutoff,
    ratedUntil: until,
  }
  const legacy: MigrationEvidence['legacy'] = [
    {
      ...base,
      kind: 'computer',
      resourceId: 'b1',
      orderId: 'o1',
      priceId: 'price1',
      subscription: 'sub1',
      paidLineId: 'l1',
      scheduleItemId: 'si1',
      paidThrough: from,
      ratedFrom: from,
      replacementMinor: 1000,
      renewalStoppedAt: null,
    },
    {
      ...base,
      kind: 'computer',
      resourceId: 'b2',
      orderId: 'o2',
      priceId: 'price1',
      subscription: 'sub2',
      paidLineId: 'l2',
      scheduleItemId: 'si2',
      paidThrough: cutoff,
      replacementMinor: 500,
    },
    {
      ...base,
      kind: 'backup',
      resourceId: 'b2',
      orderId: 'o2',
      priceId: 'backup',
      subscription: 'sub2',
      paidLineId: 'l3',
      scheduleItemId: 'si3',
      paidThrough: cutoff,
      replacementMinor: 100,
    },
  ]
  const event = {
    accountId,
    eventId: 'token',
    serviceAt: until - 1,
    amountMinor: 200,
    state: 'rated' as const,
  }
  const evidence: MigrationEvidence = {
    accountId,
    currency,
    live: false,
    revision: 'm1',
    validUntil: until + 5000,
    from,
    until,
    verifiedCustomers: [{ accountId, customer }],
    inventory: {
      accountId,
      from,
      until,
      resources: [
        { kind: 'computer', resourceId: 'b1', priceId: 'price1' },
        { kind: 'computer', resourceId: 'b2', priceId: 'price1' },
        { kind: 'backup', resourceId: 'b2', priceId: 'backup' },
      ],
    },
    legacy,
    usage: [event, event, { ...event, eventId: 'covered', state: 'external' }],
    prepaidMinor: 500,
    appliedMinor: 300,
    taxMinor: 150,
    watermark: 'w1',
    pendingInvoices: 0,
    consentVerified: true,
    targetSubscription: 'sub1',
    draft: {
      accountId,
      customer,
      currency,
      subscription: 'sub1',
      issuer: 'stripe',
      lines: legacy.map((l) => ({
        renewalItemId: l.subscription === 'sub1' ? l.scheduleItemId : null,
        kind: l.kind,
        resourceId: l.resourceId,
        priceId: l.priceId,
        from: l.paidThrough,
        until,
        amountMinor: l.replacementMinor,
      })),
      tokensMinor: 200,
      creditsMinor: 300,
      taxMinor: 150,
      totalMinor: 1650,
      balanceMinor: 200,
      watermark: 'w1',
    },
  }
  return {
    accountId,
    customer,
    currency,
    setting,
    from,
    until,
    cutoff,
    base,
    legacy,
    event,
    evidence,
  }
}
