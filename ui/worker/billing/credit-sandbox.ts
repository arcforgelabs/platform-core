import Stripe from 'stripe'
import {
  createTopUp,
  faceValueSku,
  creditEvent,
  metronomeClient,
  type CreditsEnv,
} from '../credits'
import { consoleData, type DataEnv } from '../data'
import { installation } from '../installation'
import { signedBody } from './receiver'
import { startVolume, settleVolume, type Volume } from './volume-checkout'

// Verified in the Metronome sandbox. A mode label alone cannot identify
// an opaque API token. Require access to this sandbox-only card before writes.
const card = installation.sandboxRateCard
const aud = installation.sandboxCreditType
const sku = faceValueSku
type Bindings = {
  storage: DataEnv
  origin: string
  accountId: string
  stripeAccount: string
  stripeKey: string
  signingSecret: string
  metronomeSandboxKey: string
  priceId: string
  creditProductId: string
  volume?: Volume
}

function unavailable(): never {
  throw new Error('Credit sandbox unavailable')
}

// Read-only identity checks shared with the isolated staging smoke.
export async function readSandboxProviders(
  b: Pick<Bindings, 'stripeAccount' | 'stripeKey' | 'metronomeSandboxKey'>
) {
  if (
    !/^acct_[A-Za-z0-9]+$/.test(b.stripeAccount) ||
    !/^(sk|rk)_test_[a-zA-Z0-9]+$/.test(b.stripeKey) ||
    !b.metronomeSandboxKey?.trim() ||
    /^(?:sk|rk|pk)_(?:test|live)_/.test(b.metronomeSandboxKey.trim())
  )
    unavailable()
  const stripe = new Stripe(b.stripeKey, {
    httpClient: Stripe.createFetchHttpClient((url, init) =>
      fetch(url, { ...init, redirect: 'error' })
    ),
    maxNetworkRetries: 0,
    timeout: 10000,
  })
  if ((await stripe.accounts.retrieveCurrent()).id !== b.stripeAccount)
    unavailable()
  const metronome = metronomeClient(b.metronomeSandboxKey)
  const result = await metronome(
    'POST',
    '/v1/contract-pricing/rate-cards/get',
    { id: card }
  )
  const data = result.data as {
    data?: { id?: string; archived_at?: string }
  } | null
  if (result.status !== 200 || data?.data?.id !== card || data.data.archived_at)
    unavailable()
  return { stripe, metronome }
}

// Only fetch belongs on the public Worker. start is for an authenticated
// operator job using the same dedicated bindings and single-use database.
export function creditSandbox(b: Bindings) {
  async function checked() {
    if (
      !b.storage ||
      Object.keys(b.storage).length !== 1 ||
      !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(b.accountId) ||
      !/^whsec_[a-zA-Z0-9]+$/.test(b.signingSecret) ||
      !b.origin.startsWith('https://') ||
      new URL(b.origin).origin !== b.origin ||
      b.creditProductId !== installation.sandboxCreditProduct ||
      !/^price_[a-zA-Z0-9]+$/.test(b.priceId)
    )
      unavailable()
    const { stripe, metronome } = await readSandboxProviders(b)
    const env: CreditsEnv = {
      ...b.storage,
      CHECKOUT_ORIGIN: b.origin,
      CREDITS_MODE: 'sandbox',
      STRIPE_TAX: 'automatic',
      STRIPE_SECRET_KEY: b.stripeKey,
      STRIPE_WEBHOOK_SECRET: b.signingSecret,
      METRONOME_API_KEY: b.metronomeSandboxKey,
      METRONOME_CONFIG: JSON.stringify({
        rate_card_id: card,
        credit_product_id: b.creditProductId,
        credit_type_id: aud,
      }),
      CREDIT_PACKS: JSON.stringify([
        {
          sku,
          label: 'A$50 credits plus applicable tax',
          price_id: b.priceId,
          price_cents: 5000,
          commit_cents: 5000,
        },
      ]),
    }
    const storage = consoleData(env)
    if (!storage) unavailable()
    const db = await storage.forAccount(b.accountId)
    const volume = b.volume && {
      volume: b.volume,
      accountId: b.accountId,
      origin: b.origin,
      stripe,
      // Like createTopUp and creditEvent, only the operator and signed
      // webhook write billing rows. Account-scoped readers cannot write.
      db: storage.system(),
      metronome,
      config: {
        rate_card_id: card,
        credit_product_id: b.creditProductId,
        credit_type_id: aud,
      },
    }
    return { env, metronome, stripe, db, volume }
  }
  return {
    async start(amountCents?: number) {
      const { env, metronome, stripe, db, volume } = await checked()
      if (volume ? amountCents === undefined : amountCents !== undefined)
        unavailable()
      const price = await stripe.prices.retrieve(b.priceId)
      if (price.tax_behavior !== 'exclusive' || price.livemode !== false)
        unavailable()
      const found = await metronome(
        'GET',
        '/v1/customers?ingest_alias=' + b.accountId
      )
      const customers = (found.data as { data?: unknown } | null)?.data
      if (found.status !== 200 || !Array.isArray(customers) || customers.length)
        unavailable()
      // The disposable database also enforces this atomically at insert.
      if (
        await db
          .prepare('SELECT id FROM credit_topups WHERE account_id = ? LIMIT 1')
          .bind(b.accountId)
          .first()
      )
        unavailable()
      if (volume) {
        if (
          price.product !== volume.volume.product ||
          !price.active ||
          price.currency !== 'aud' ||
          price.type !== 'one_time'
        )
          unavailable()
        return startVolume(volume, amountCents!)
      }
      return createTopUp(env, {
        accountId: b.accountId,
        uid: 'credit-sandbox',
        sku,
      })
    },
    async fetch(request: Request) {
      const reply = (status: number) =>
        new Response(null, { status, headers: { 'cache-control': 'no-store' } })
      if (
        !b?.origin?.startsWith('https://') ||
        request.url !== b.origin + '/stripe/credits/sandbox'
      )
        return reply(404)
      const body = await signedBody(request)
      if (body instanceof Response) return body
      let event: Stripe.Event
      try {
        if (!b.signingSecret) return reply(503)
        event = await Stripe.webhooks.constructEventAsync(
          body.payload,
          body.signature,
          b.signingSecret,
          300,
          Stripe.createSubtleCryptoProvider()
        )
      } catch {
        return reply(400)
      }
      const session = event?.data?.object as Stripe.Checkout.Session | undefined
      if (
        event?.object !== 'event' ||
        event.livemode !== false ||
        event.account ||
        event.context ||
        ![
          'checkout.session.completed',
          'checkout.session.async_payment_succeeded',
          'checkout.session.async_payment_failed',
        ].includes(event.type) ||
        session?.object !== 'checkout.session' ||
        session.mode !== 'payment' ||
        session.livemode !== false ||
        !session.id?.startsWith('cs_test_') ||
        !session.metadata?.topup_id ||
        session.client_reference_id !== session.metadata.topup_id ||
        session.metadata.account_id !== b.accountId
      )
        return reply(400)
      try {
        const { env, db, volume } = await checked()
        if (volume) {
          await settleVolume(
            volume,
            event,
            session.metadata.topup_id,
            session.id
          )
          return reply(204)
        }
        const row = await db
          .prepare(
            'SELECT id FROM credit_topups WHERE id = ? AND session_id = ? AND account_id = ? AND sku = ? AND price_id = ? AND price_cents = 5000'
          )
          .bind(
            session.metadata.topup_id,
            session.id,
            b.accountId,
            sku,
            b.priceId
          )
          .first()
        if (!row) return reply(400)
        await creditEvent(env, event)
        return reply(204)
      } catch {
        return reply(503)
      }
    },
  }
}
