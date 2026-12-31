import type Stripe from 'stripe'
import { expect, it } from 'vitest'
import { purchaseQuote, purchaseFromSku } from '../../src/lib/credit-purchase'
import { validPurchaseLines } from '../credits'

it('prices only this purchase in cents and rejects invalid amounts', () => {
  for (const [amount, percent, fee] of [
    [500, 30, 150],
    [505, 30, 152],
    [2000, 30, 600],
    [4999, 30, 1500],
    [5000, 25, 1250],
    [10000, 20, 2000],
    [50000, 15, 7500],
    [200000, 10, 20000],
  ]) {
    expect(purchaseFromSku('credit-v0-' + amount)).toEqual({
      amount,
      percent,
      fee,
      subtotal: amount + fee,
      sku: 'credit-v0-' + amount,
    })
  }
  for (const sku of ['499', '500.1', '0500', '5e2', '99999999'])
    expect(purchaseFromSku('credit-v0-' + sku)).toBeNull()
})
it('matches both lines to the saved top-up and rejects mismatched totals and fees', () => {
  const line = (amount: number, product: object) =>
    ({
      currency: 'aud',
      quantity: 1,
      amount_discount: 0,
      amount_subtotal: amount,
      amount_tax: amount / 10,
      amount_total: amount + amount / 10,
      price: { product, unit_amount: amount, tax_behavior: 'exclusive' },
    }) as Stripe.LineItem
  const credit = line(2000, { id: 'prod_credit' })
  const fee = line(600, { id: 'prod_fee', metadata: { credit_fee: 'test' } })
  const matches = (items: Stripe.LineItem[], total = 2860) =>
    validPurchaseLines(
      items,
      'prod_credit',
      'test',
      purchaseQuote(2000)!,
      total
    )
  expect(matches([fee, credit])).toBe(true)
  expect(matches([credit])).toBe(false)
  expect(matches([credit, fee], 2600)).toBe(false)
  expect(matches([credit, { ...fee, quantity: 2 }])).toBe(false)
  expect(
    matches([
      credit,
      line(600, { id: 'prod_fee', metadata: { credit_fee: 'other' } }),
    ])
  ).toBe(false)
})
