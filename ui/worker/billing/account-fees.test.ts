import { expect, it } from 'vitest'
import {
  creditCheckoutDetails,
  quoteAccount,
  reconcilePurchase,
  verifyGrant,
} from './account-fees'
import { parseCreditAmount, quickCredits } from './credit-quote'

const pilot = { accountId: 'c12345', customer: 'cus_one', live: false }
const account = { ...pilot, complete: true, paid: [] }
const evidence = {
  kind: 'credit_purchase',
  currency: 'aud',
  paymentStatus: 'paid',
} as const
const paid = {
  ...evidence,
  ...pilot,
  topup: 'old',
  session: 'cs_old',
  payment: 'pi_old',
  face: 9000,
  fee: 2700,
  tax: 1170,
  total: 12870,
  refunded: 0,
  lost: 0,
  disputed: 0,
}
const quote = (face: number) => quoteAccount(account, 'new', face, 10)
it('quotes AUD cents, once, before Stripe Tax', () => {
  expect(quickCredits).toEqual([2000, 5000, 10000])
  expect(parseCreditAmount('5.05')).toBe(505)
  for (const n of [499, 500.5, NaN, 99999999]) expect(() => quote(n)).toThrow()
  expect(quote(500)).toMatchObject({ face: 500, fee: 150, subtotal: 650 })
  expect(quote(505).fee).toBe(152)
  for (const [n, bps] of [
    [10000, 2500],
    [100000, 2000],
    [10000000, 1500],
  ]) {
    const from = (prior: number) =>
      quoteAccount(
        {
          ...account,
          paid: [{ ...paid, face: prior, total: prior + paid.fee + paid.tax }],
        },
        'next',
        500,
        10
      )
    expect(from(n - 1).lines[0]).toMatchObject({ face: 1, bps: bps + 500 })
    expect(from(n).lines[0].bps).toBe(bps)
    expect(from(n + 1).lines[0].bps).toBe(bps)
    expect(quote(n).lines.at(-1)?.bps).toBe(bps + 500)
  }
})
it('counts settled face once and holds only disputed or reversed principal', () => {
  const next = (p: typeof paid) =>
    quoteAccount({ ...account, paid: [p, { ...p }] }, 'next', 2000, 10)
  expect(next(paid)).toMatchObject({
    prior: 9000,
    fee: 550,
    subtotal: 2550,
    lines: [
      { face: 1000, bps: 3000, fee: 300 },
      { face: 1000, bps: 2500, fee: 250 },
    ],
  })
  for (const field of ['refunded', 'lost', 'disputed']) {
    expect(next({ ...paid, [field]: 1001 })).toMatchObject({
      prior: 7999,
      fee: 600,
    })
  }
  expect(next({ ...paid, refunded: 9000 }).prior).toBe(0)
  expect(() => next({ ...paid, lost: 8000, refunded: 2000 })).toThrow()
})
it('blocks incomplete history, mixed accounts and conflicting evidence', () => {
  expect(() =>
    quoteAccount({ ...account, complete: false }, 'next', 500, 10)
  ).toThrow()
  for (const changes of [
    { accountId: 'other' },
    { customer: 'cus_x' },
    { live: true },
    { total: 1 },
    { payment: 'pi_x' },
    { topup: 'other', session: 'cs_other' },
    { topup: 'other', payment: 'pi_other' },
    { lost: 1 },
  ]) {
    expect(() =>
      quoteAccount(
        { ...account, paid: [paid, { ...paid, ...changes }] },
        'next',
        500,
        10
      )
    ).toThrow()
  }
})
it('uses the better active paid plan or lifetime rate, then applies signed terms', () => {
  const subscription = {
    ...pilot,
    id: 'sub',
    status: 'active',
    paidUntil: 11,
    bps: 2200,
  }
  const deal = {
    accountId: pilot.accountId,
    id: 'sla',
    from: 10,
    until: 12,
    bps: 2400,
  }
  const a = { ...account, subscription, deal }
  expect(quoteAccount(a, 'a', 500, 10).lines[0].bps).toBe(2200)
  expect(quoteAccount(a, 'a', 100500, 10).lines.at(-1)?.bps).toBe(2000)
  expect(quoteAccount(a, 'a', 500, 11).lines[0].bps).toBe(2400)
  expect(quoteAccount(a, 'a', 500, 12).lines[0].bps).toBe(3000)
  expect(
    quoteAccount({ ...a, deal: { ...deal, bps: 1500 } }, 'a', 500, 10).lines[0]
      .bps
  ).toBe(1500)
  expect(
    quoteAccount(
      { ...a, subscription: { ...subscription, status: 'past_due' } },
      'a',
      500,
      10
    ).lines[0].bps
  ).toBe(2400)
  expect(() =>
    quoteAccount(
      { ...a, subscription: { ...subscription, customer: 'cus_x' } },
      'a',
      500,
      10
    )
  ).toThrow()
})
it('keeps parallel quotes independent and settles against saved terms', () => {
  const a = { ...account, paid: [paid] }
  const first = quoteAccount(a, 'first', 500, 10)
  const second = quoteAccount(a, 'second', 500, 10)
  expect(Object.isFrozen(second)).toBe(true)
  const p = {
    ...evidence,
    ...pilot,
    topup: first.topup,
    payment: 'pi_1',
    session: 'cs_1',
    face: 500,
    fee: 150,
    tax: 65,
    total: 715,
    refunded: 0,
    lost: 0,
    disputed: 0,
  }
  expect(quoteAccount({ ...a, paid: [paid, p] }, 'third', 500, 11).fee).toBe(
    150
  )
  expect(second.fee).toBe(150)
  expect(reconcilePurchase(first, p.session, p)).toEqual({
    eligible: 500,
    originalFace: 500,
    reviewAdjustment: false,
  })
  expect(
    reconcilePurchase(first, p.session, { ...p, refunded: 100 })
      .reviewAdjustment
  ).toBe(true)
  for (const change of [
    { fee: 125, total: 690 },
    { tax: 64 },
    { session: 'wrong' },
    { customer: 'wrong' },
    { face: 650, fee: 0 },
  ])
    expect(() =>
      reconcilePurchase(first, p.session, { ...p, ...change })
    ).toThrow()
})
it('requires one matching original prepaid grant without a second invoice', () => {
  const pin = {
    accountId: pilot.accountId,
    customerId: 'mc',
    contractId: 'contract',
    product: 'product',
    creditType: 'credit',
  }
  const commit = {
    ...pin,
    name: 'Top-up new',
    type: 'PREPAID',
    id: 'commit',
    amountCents: 500,
    invoiced: false,
  }
  expect(verifyGrant(quote(500), pin, [commit])).toBe(commit.id)
  for (const rows of [
    [],
    [commit, commit],
    [{ ...commit, amountCents: 650 }],
    [{ ...commit, invoiced: true }],
    [{ ...commit, contractId: 'other' }],
  ])
    expect(() => verifyGrant(quote(500), pin, rows)).toThrow()
})
it('rejects gifts, staff awards, usage, foreign currencies and pending payments at runtime', () => {
  for (const change of [
    { kind: 'gift' },
    { kind: 'staff' },
    { kind: 'usage' },
    { currency: 'usd' },
    { paymentStatus: 'unpaid' },
  ]) {
    const row = Object.assign({}, paid, change)
    expect(() =>
      quoteAccount({ ...account, paid: [row] }, 'next', 500, 10)
    ).toThrow()
  }
})
it('spans all bands with one rounding and immutable fee lines', () => {
  const q = quote(10000505)
  expect(q.lines.map((l) => l.face)).toEqual([10000, 90000, 9900000, 505])
  expect(q.fee).toBe(3000 + 22500 + 1980000 + 76)
  expect(Object.isFrozen(q.lines) && q.lines.every(Object.isFrozen)).toBe(true)
  const split = quoteAccount(
    { ...account, paid: [{ ...paid, face: 9995, total: 13865 }] },
    'new',
    503,
    10
  )
  expect(split.lines.map((l) => l.fee)).toEqual([2, 124])
  expect(split.fee).toBe(126)
})
it('shows one purchase fee and the same savings explanation at Checkout and on the invoice', () => {
  const q = quoteAccount({ ...account, paid: [paid] }, 'next', 2000, 10)
  const details = creditCheckoutDetails(q, 'prod_credits', 'prod_fee')
  expect(
    details.line_items.map((i) => [
      i.price_data.product,
      i.price_data.unit_amount,
    ])
  ).toEqual([
    ['prod_credits', 2000],
    ['prod_fee', 550],
  ])
  const memo = details.invoice_creation.invoice_data.description
  expect(memo).toContain('Lifetime purchase discount')
  expect(memo).toContain('A$0.50')
  expect(details.custom_text.submit.message).toBe(memo)
  expect(
    creditCheckoutDetails(quote(500), 'credit', 'fee').custom_text.submit
      .message
  ).toContain('Standard')
})
it('names the winning benefit and omits waived charges', () => {
  const a = {
    ...account,
    subscription: {
      ...pilot,
      id: 'sub_private',
      status: 'active',
      paidUntil: 11,
      bps: 2000,
    },
  }
  const render = (bps: number) =>
    creditCheckoutDetails(
      quoteAccount(
        {
          ...a,
          deal: {
            accountId: pilot.accountId,
            id: 'private',
            from: 1,
            until: 12,
            bps,
          },
        },
        'new',
        500,
        10
      ),
      'credits',
      'fee'
    )
  expect(render(2500).custom_text.submit.message).toContain(
    'Subscription discount'
  )
  expect(render(0).custom_text.submit.message).toContain('Negotiated rate')
  expect(render(0).line_items).toHaveLength(1)
  expect(JSON.stringify(render(0))).not.toContain('private')
})
