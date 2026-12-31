import Stripe from 'stripe'
import { expect, it, vi } from 'vitest'
import { sandboxBilling } from './orders'

// Local serializable store only. A second adapter shares the same committed
// state, so losing the response cannot lose or duplicate an inbox entry.
function ledger() {
  let rows = new Map<string, unknown>()
  let queue = Promise.resolve()
  type Services = Parameters<typeof sandboxBilling>[2]
  const transaction: Services['transaction'] = (fn) => {
    const result = queue.then(async () => {
      const next = structuredClone(rows)
      const value = await fn({
        get: async <T>(k: string) => next.get(k) as T | undefined,
        put: async (k, v) => {
          next.set(k, structuredClone(v))
        },
      })
      rows = next
      return value
    })
    queue = result.then(
      () => {},
      () => {}
    )
    return result
  }
  return transaction
}

it('binds the request and releases one verified order across late, concurrent and retried deliveries', async () => {
  const request = {
    version: 1,
    accountId: 'c00001',
    actorId: 'user-a',
    requestId: 'req1',
    source: { kind: 'template', id: 'template1', revision: 't1' },
    placement: {
      kind: 'existing',
      host: { computerId: 'b00001', gatewayId: 'gw-a', generation: 2 },
    },
  } as const
  const secret = crypto.randomUUID()
  let allowed = true
  const validUntil = Date.now() + 60000
  const transaction = ledger()
  let current: Stripe.Invoice | null = null
  const connect = () =>
    sandboxBilling(request.accountId, 'test:c00001:cus_a', {
      transaction,
      webhookSecret: secret,
      authorized: async () => allowed,
      price: async () => ({
        priceId: 'price_a',
        currency: 'AUD',
        amountMinor: 500,
        validUntil,
        recurringMinor: 0,
        usageTerms: 'metered',
      }),
      settledInvoice: async () => current,
    })
  const adapter = connect()
  const [offer, retry] = await Promise.all([
    adapter.quote(request),
    connect().quote(request),
  ])
  expect(offer).toEqual(retry)
  await expect(
    adapter.quote({ ...request, source: { ...request.source, revision: 't2' } })
  ).rejects.toThrow('conflict')
  const { orderId, actorId, quoteRevision } = offer
  await expect(adapter.accept(orderId, actorId, 'old')).rejects.toThrow(
    'conflict'
  )
  await adapter.accept(orderId, actorId, quoteRevision)
  const unaccepted = await adapter.quote({ ...request, requestId: 'req2' })
  const invoice = {
    id: 'in_a',
    livemode: false,
    status: 'paid',
    customer: 'cus_a',
    currency: 'aud',
    amount_paid: 500,
    amount_due: 500,
    amount_remaining: 0,
    post_payment_credit_notes_amount: 0,
    metadata: {
      order_id: orderId,
      quote_revision: quoteRevision,
      account_id: request.accountId,
    },
    lines: {
      has_more: false,
      data: [
        {
          livemode: false,
          currency: 'aud',
          quantity: 1,
          pricing: { price_details: { price: 'price_a' } },
        },
      ],
    },
  }
  const send = async (id: string) => {
    const payload = JSON.stringify({
      id,
      type: 'invoice.paid',
      livemode: false,
      data: { object: invoice },
    })
    const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret,
    })
    return connect().receive(payload, signature)
  }
  await expect(adapter.receive('{}', 'invalid')).rejects.toThrow('invalid')
  await expect(send('evt1')).rejects.toThrow('unavailable')
  const captured = {
    customer: 'cus_a',
    status: 'succeeded',
    currency: 'aud',
    livemode: false,
  }
  const charge = {
    ...captured,
    payment_intent: 'pi_a',
    amount_captured: 500,
    amount_refunded: 0,
    disputed: false,
  }
  const settled = {
    ...invoice,
    payments: {
      has_more: false,
      data: [
        {
          invoice: 'in_a',
          amount_paid: 500,
          status: 'paid',
          currency: 'aud',
          livemode: false,
          payment: {
            type: 'payment_intent',
            payment_intent: {
              ...captured,
              id: 'pi_a',
              amount_received: 500,
              latest_charge: charge,
            },
          },
        },
      ],
    },
  }
  for (const change of [
    { payments: undefined },
    { amount_paid_off_stripe: 500 },
    { amount_paid: 501 },
    { customer: 'cus_other' },
    { currency: 'usd' },
    { livemode: true },
    { metadata: { ...invoice.metadata, account_id: 'c00002' } },
  ]) {
    current = { ...settled, ...change } as unknown as Stripe.Invoice
    await expect(send('evt1')).rejects.toThrow('conflict')
  }
  expect(await adapter.verified(orderId)).toBeNull()
  current = settled as unknown as Stripe.Invoice
  const clock = vi.spyOn(Date, 'now').mockReturnValue(validUntil)
  try {
    await expect(
      adapter.accept(unaccepted.orderId, actorId, unaccepted.quoteRevision)
    ).rejects.toThrow('expired')
    const results = await Promise.all([
      send('evt1'),
      send('evt2'),
      send('evt1'),
    ])
    const published = results.filter(Boolean)
    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({ ...offer, paymentState: 'verified' })
    expect(await connect().verified(orderId)).toEqual(published[0])
    expect(await send('evt2')).toBeNull()
    charge.amount_refunded = 100
    await expect(connect().verified(orderId)).rejects.toThrow('conflict')
    allowed = false
    await expect(send('evt1')).rejects.toThrow('denied')
  } finally {
    clock.mockRestore()
  }
})

it('requires a fresh entitlement on every zero-due shared gateway lookup', async () => {
  const request = {
    version: 1,
    accountId: 'c00001',
    actorId: 'owner',
    requestId: 'reuse',
    placement: {
      kind: 'existing',
      host: { computerId: 'b1', gatewayId: 'g1', generation: 1 },
    },
    source: { kind: 'template', id: 't', revision: 'r1' },
  } as const
  let entitled = false
  let recurringMinor = 500
  const billing = sandboxBilling(request.accountId, 'test:c00001:cus_a', {
    transaction: ledger(),
    authorized: async () => true,
    webhookSecret: crypto.randomUUID(),
    price: async () => ({
      priceId: 'shared',
      currency: 'AUD',
      amountMinor: 0,
      recurringMinor,
      validUntil: Date.now() + 60000,
      usageTerms: 'metered',
    }),
    settledInvoice: async () => null,
    entitled: async () => entitled,
  })
  await expect(billing.quote(request)).rejects.toThrow('invalid')
  recurringMinor = 0
  const { orderId, actorId, quoteRevision } = await billing.quote(request)
  await billing.accept(orderId, actorId, quoteRevision)
  expect(await billing.verified(orderId)).toBeNull()
  entitled = true
  const first = await billing.verified(orderId)
  expect(first).toMatchObject({
    orderId,
    quoteRevision,
    paymentState: 'verified',
    amountMinor: 0,
  })
  expect(await billing.verified(orderId)).toEqual(first)
  entitled = false
  expect(await billing.verified(orderId)).toBeNull()
})
