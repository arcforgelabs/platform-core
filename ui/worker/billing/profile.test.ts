import type Stripe from 'stripe'
import { expect, it } from 'vitest'
import { profileReader } from './profile'

it('opens only the payment method flow and rejects a config that can pause subscriptions', async () => {
  const pilot = { accountId: 'c00001', customer: 'cus_a', live: false }
  const disabled = { enabled: false }
  const features = {
    payment_method_update: { enabled: true },
    subscription_cancel: disabled,
    subscription_update: disabled,
    invoice_history: disabled,
    customer_update: disabled,
  }
  const requests: unknown[] = []
  const stripe = {
    billingPortal: {
      configurations: {
        retrieve: async () => ({
          id: 'bpc_a',
          livemode: false,
          active: true,
          features,
        }),
      },
      sessions: {
        create: async (params: unknown) => {
          requests.push(params)
          return {
            configuration: 'bpc_a',
            customer: 'cus_a',
            livemode: false,
            url: 'https://billing.stripe.com/p/test',
          }
        },
      },
    },
  } as unknown as Stripe
  const reader = profileReader(stripe, {
    BILLING_SANDBOX_PORTAL: 'bpc_a',
    CHECKOUT_ORIGIN: 'https://console.example',
  })
  expect(await reader.openMethod(pilot)).toBe(
    'https://billing.stripe.com/p/test'
  )
  await expect(reader.openMethod({ ...pilot, live: true })).rejects.toThrow(
    'denied'
  )
  Object.assign(features, { subscription_pause: { enabled: true } })
  await expect(reader.openMethod(pilot)).rejects.toThrow('denied')
  expect(requests).toMatchObject([
    {
      customer: 'cus_a',
      configuration: 'bpc_a',
      flow_data: { type: 'payment_method_update' },
    },
  ])
})

it('returns masked card metadata with the creation time in milliseconds', async () => {
  const method = {
    type: 'card',
    customer: 'cus_a',
    livemode: false,
    created: 1800000000,
    card: {
      brand: 'visa',
      last4: '4242',
      exp_month: 5,
      exp_year: 2031,
      fingerprint: 'private',
    },
  }
  const stripe = {
    customers: {
      retrieve: async () => ({
        id: 'cus_a',
        livemode: false,
        invoice_settings: { default_payment_method: method },
      }),
    },
  } as unknown as Stripe
  const profile = await profileReader(stripe, {}).profile({
    accountId: 'c00001',
    customer: 'cus_a',
    live: false,
  })
  expect(profile.card).toEqual({
    brand: 'visa',
    last4: '4242',
    expMonth: 5,
    expYear: 2031,
    createdAt: 1800000000000,
  })
})
