import type Stripe from 'stripe'
import type { CheckoutEnv } from '../checkout'
import type { BillingProfile } from './profile-contract'
import { idOf, type Pilot } from './reconcile'

export function profileReader(stripe: Stripe, env: CheckoutEnv) {
  const configuration = env.BILLING_SANDBOX_PORTAL
  const origin = env.CHECKOUT_ORIGIN
  async function allowed(pilot: Pilot) {
    if (
      pilot.live ||
      !configuration ||
      !/^bpc_[A-Za-z0-9]{1,64}$/.test(configuration) ||
      !origin ||
      !origin.startsWith('https://') ||
      new URL(origin).origin !== origin
    )
      return false
    const config =
      await stripe.billingPortal.configurations.retrieve(configuration)
    const f = config.features
    return (
      config.id === configuration &&
      config.active === true &&
      config.livemode === false &&
      f.payment_method_update.enabled === true &&
      f.subscription_cancel.enabled === false &&
      (f.subscription_pause === undefined ||
        f.subscription_pause.enabled === false) &&
      f.subscription_update.enabled === false &&
      f.invoice_history.enabled === false &&
      f.customer_update.enabled === false
    )
  }
  return {
    async profile(pilot: Pilot): Promise<BillingProfile> {
      const customer = await stripe.customers.retrieve(pilot.customer, {
        expand: ['invoice_settings.default_payment_method'],
      })
      if (
        customer.deleted ||
        customer.id !== pilot.customer ||
        customer.livemode !== pilot.live
      )
        throw new Error('unavailable')
      const method = customer.invoice_settings.default_payment_method
      let card = null
      if (
        method &&
        typeof method !== 'string' &&
        method.type === 'card' &&
        method.card
      ) {
        if (
          idOf(method.customer) !== customer.id ||
          method.livemode !== pilot.live ||
          !/^\d{4}$/.test(method.card.last4)
        )
          throw new Error('conflict')
        card = {
          brand: method.card.brand,
          last4: method.card.last4,
          expMonth: method.card.exp_month,
          expYear: method.card.exp_year,
          createdAt: method.created * 1000,
        }
      }
      return {
        card,
        email: customer.email,
        name: customer.name ?? null,
        country: customer.address?.country ?? null,
        canUpdate: await allowed(pilot).catch(() => false),
      }
    },
    async openMethod(pilot: Pilot) {
      if (!(await allowed(pilot))) throw new Error('denied')
      const portal = await stripe.billingPortal.sessions.create({
        customer: pilot.customer,
        configuration,
        return_url: origin + '/billing',
        flow_data: {
          type: 'payment_method_update',
          after_completion: {
            type: 'redirect',
            redirect: { return_url: origin + '/billing' },
          },
        },
      })
      const url = new URL(portal.url)
      if (
        portal.livemode !== false ||
        portal.customer !== pilot.customer ||
        idOf(portal.configuration) !== configuration ||
        url.origin !== 'https://billing.stripe.com' ||
        url.username ||
        url.password
      )
        throw new Error('conflict')
      return url.href
    },
  }
}
