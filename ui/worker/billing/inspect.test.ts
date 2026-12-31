import { it, expect, vi } from 'vitest'
import { inspectSandbox } from './inspect'
import { rehearsalFixture } from './rehearsal.fixture'

it('holds on account drift, active legacy renewal or unsettled invoices using reads only', async () => {
  const { setting, customer, evidence } = rehearsalFixture()
  evidence.validUntil = Date.now() + 60000
  const env = {
    BILLING_SHADOW: setting,
    STRIPE_SECRET_KEY: 'rk_test_local',
    BILLING_SANDBOX_ACCOUNT: 'acct_test',
  }
  const subscriptions = ['sub1', 'sub2'].map((id, index) => ({
    id,
    customer,
    livemode: false,
    currency: 'aud',
    status: index ? 'canceled' : 'active',
    cancel_at: null,
    cancel_at_period_end: false,
    ended_at: index ? evidence.legacy[1].paidThrough / 1000 : null,
    items: {
      has_more: false,
      data: evidence.legacy
        .filter((row) => row.subscription === id)
        .map((row) => ({
          id: row.scheduleItemId,
          subscription: id,
          livemode: false,
          quantity: 1,
          price: { id: row.priceId, livemode: false },
          current_period_end: row.paidThrough / 1000,
        })),
    },
  }))
  let pending = false
  let future = false
  const read = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init)
    if (req.method !== 'GET') throw new Error('unexpected write')
    const url = new URL(req.url)
    switch (url.pathname) {
      case '/v1/account':
        return Response.json({ id: 'acct_test' })
      case '/v1/customers/cus_a':
        return Response.json({ id: customer, livemode: false })
      case '/v1/subscription_schedules':
        return Response.json({
          has_more: false,
          data: future
            ? [
                {
                  customer,
                  livemode: false,
                  status: 'not_started',
                  subscription: null,
                },
              ]
            : [],
        })
      case '/v1/subscriptions':
        return Response.json({ has_more: false, data: subscriptions })
      case '/v1/invoiceitems':
        return Response.json({ has_more: false, data: [] })
      case '/v1/invoices':
        return Response.json({
          has_more: false,
          data:
            pending && url.searchParams.get('status') === 'open' ? [{}] : [],
        })
      default:
        throw new Error('unexpected path')
    }
  })
  vi.stubGlobal('fetch', read)
  try {
    expect(
      await inspectSandbox({ ...env, STRIPE_SECRET_KEY: undefined }, evidence)
    ).toMatchObject({ state: 'review' })
    expect(read).not.toHaveBeenCalled()
    expect(
      await inspectSandbox(
        { ...env, BILLING_SANDBOX_ACCOUNT: 'acct_other' },
        evidence
      )
    ).toMatchObject({ state: 'review' })
    expect(await inspectSandbox(env, evidence)).toMatchObject({
      state: 'observed',
    })
    future = true
    expect(await inspectSandbox(env, evidence)).toMatchObject({
      reason: 'schedule',
    })
    future = false
    pending = true
    expect(await inspectSandbox(env, evidence)).toMatchObject({
      reason: 'invoice',
    })
    subscriptions[1].status = 'active'
    expect(await inspectSandbox(env, evidence)).toMatchObject({
      reason: 'renewal',
    })
  } finally {
    vi.unstubAllGlobals()
  }
})
