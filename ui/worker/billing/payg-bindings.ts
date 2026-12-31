import type { CheckoutEnv } from '../checkout'
import type { ConsoleDb } from '../db'
import { installation } from '../installation'
import { prepaidOrder } from './prepaid-order'

// Only the reviewed, short-lived deployment can supply this tuple. No
// request fields, default database, subscription key or live key fallback.
export interface PaygBindings {
  PAYG_TEST_SETTINGS?: string
  PAYG_TEST_STRIPE?: string
  PAYG_TEST_SIGNATURE?: string
  PAYG_TEST_METER?: string
}

const origin = 'https://platform.arcforge.au'
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export function trialOnly(env: CheckoutEnv) {
  return [
    env.PAYG_TEST_DB,
    env.PAYG_TEST_SETTINGS,
    env.PAYG_TEST_STRIPE,
    env.PAYG_TEST_SIGNATURE,
    env.PAYG_TEST_METER,
  ].some((x) => x !== undefined)
    ? installation.trialAccount
    : undefined
}
export function bindTrial(
  env: CheckoutEnv,
  orders?: ConsoleDb,
  trialStore?: ConsoleDb
) {
  const {
    PAYG_TEST_DB: db,
    PAYG_TEST_STRIPE: stripeKey,
    PAYG_TEST_SIGNATURE: signingSecret,
    PAYG_TEST_METER: metronomeSandboxKey,
    PAYG_TEST_SETTINGS: settings,
  } = env
  if (!settings) return
  try {
    const s = JSON.parse(settings)
    if (
      ![
        'account',
        'uid',
        'order',
        'price',
        'candidate',
        'stripeAccount',
        'usageProduct',
      ].every((k) => typeof s[k] === 'string')
    )
      return
    if (
      s.account !== installation.trialAccount ||
      !uuid.test(s.uid) ||
      !uuid.test(s.order) ||
      s.uid === s.order ||
      !/^[a-f0-9]{40}$/.test(s.candidate) ||
      !uuid.test(s.usageProduct) ||
      !/^price_[a-zA-Z0-9]+$/.test(s.price) ||
      !/^acct_[a-zA-Z0-9]+$/.test(s.stripeAccount) ||
      !Number.isSafeInteger(s.start) ||
      !Number.isSafeInteger(s.expires) ||
      s.start % 1000 !== 0 ||
      s.expires % 1000 !== 0 ||
      s.start > Date.now() ||
      s.expires <= Date.now() ||
      s.expires - s.start > 3600000 ||
      env.CHECKOUT_ORIGIN !== origin ||
      env.CONSOLE_WRITE_FREEZE === 'true' ||
      env.SANDBOX_ORDER ||
      env.SANDBOX_CHECKOUT_KEY ||
      env.SANDBOX_WEBHOOK_SECRET ||
      !db ||
      !stripeKey ||
      !/^rk_test_[a-zA-Z0-9]{20,200}$/.test(stripeKey) ||
      stripeKey === env.STRIPE_SECRET_KEY ||
      !signingSecret ||
      signingSecret === env.STRIPE_WEBHOOK_SECRET ||
      !/^whsec_[a-zA-Z0-9]{16,200}$/.test(signingSecret) ||
      !metronomeSandboxKey?.trim() ||
      /^(sk|rk|pk|whsec)_/.test(metronomeSandboxKey) ||
      ('METRONOME_API_KEY' in env &&
        env.METRONOME_API_KEY === metronomeSandboxKey)
    )
      return
    if (!orders || !trialStore) return
    const {
      account,
      uid,
      order,
      price,
      stripeAccount,
      usageProduct,
      start,
      expires,
      hourlyE8,
      holdE8,
    } = s
    return prepaidOrder(
      {
        account,
        uid,
        order,
        price,
        stripeAccount,
        usageProduct,
        start,
        expires,
        origin,
        trialStore,
        stripeKey,
        signingSecret,
        metronomeSandboxKey,
      },
      orders,
      { account, order, hourlyE8, holdE8, expires, candidate: s.candidate }
    )
  } catch {
    return
  }
}
