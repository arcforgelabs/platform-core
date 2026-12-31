import type { DataEnv } from '../data'
import { installation } from '../installation'
import { quickCredits, parseCreditAmount, quoteCredits } from './credit-quote'
import { creditSandbox } from './credit-sandbox'
import bindings from './hosted-bindings.json'

// Separate Worker entry. No Console router, public operator endpoint or
// account provisioning. A test owner supplies dedicated short-lived bindings.
type Settings = {
  run: string
  start: number
  expires: number
  origin: string
  accountId: string
  stripeAccount: string
  priceId: string
  product: string
  service: string
}
type Env = DataEnv & {
  TEST_SETTINGS: string
  TEST_STRIPE: string
  TEST_SIGNATURE: string
  TEST_METRONOME: string
}
function settings(env: Env) {
  const s = JSON.parse(env.TEST_SETTINGS) as Settings
  const now = Date.now()
  const host = new URL(s.origin)
  if (
    !/^[a-f0-9]{24}$/.test(s.run) ||
    host.origin !== s.origin ||
    host.protocol !== 'https:' ||
    !host.hostname.startsWith('credit-test-' + s.run + '.') ||
    !Number.isSafeInteger(s.start) ||
    !Number.isSafeInteger(s.expires) ||
    s.start > now ||
    s.expires <= now ||
    s.expires - s.start > 3600000 ||
    !/^(sk|rk)_test_[a-zA-Z0-9]+$/.test(env.TEST_STRIPE) ||
    !/^whsec_[a-zA-Z0-9]+$/.test(env.TEST_SIGNATURE) ||
    !env.TEST_METRONOME?.trim() ||
    Object.keys(env).sort().join(',') !==
      [bindings.database, 'TEST_SETTINGS', ...bindings.secrets].sort().join(',')
  )
    throw Error('Test closed')
  return s
}
function receiver(env: Env, s: Settings) {
  const {
    TEST_SETTINGS: _settings,
    TEST_STRIPE: stripeKey,
    TEST_SIGNATURE: signingSecret,
    TEST_METRONOME: metronomeSandboxKey,
    ...storage
  } = env
  return creditSandbox({
    storage,
    origin: s.origin,
    accountId: s.accountId,
    stripeAccount: s.stripeAccount,
    stripeKey,
    signingSecret,
    metronomeSandboxKey,
    priceId: s.priceId,
    creditProductId: installation.sandboxCreditProduct,
    volume: { product: s.product, service: s.service },
  })
}
export default {
  async fetch(request: Request, env: Env) {
    try {
      const s = settings(env)
      if (
        request.method === 'POST' &&
        request.url === s.origin + '/stripe/credits/sandbox'
      )
        return await receiver(env, s).fetch(request)
    } catch {
      // No provider error text or configuration in public responses.
    }
    return new Response(null, {
      status: 404,
      headers: { 'cache-control': 'no-store' },
    })
  },
}

// Only the private operator imports this factory. Never mount it on HTTP.
export function privatePurchase(env: Env, input: string) {
  const run = settings(env).run
  const amount = parseCreditAmount(input)
  if (amount === null) throw Error('Minimum purchase is A$5')
  return {
    quickCredits,
    quote: quoteCredits(amount),
    start: () => {
      const current = settings(env)
      if (current.run !== run) throw Error('Test changed')
      return receiver(env, current).start(amount)
    },
  }
}
