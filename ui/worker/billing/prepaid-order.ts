import type { ConsoleDb } from '../db'
import { beginPayg, receivePayg, type Trial } from './payg-sandbox'

// Supplied by the server only after verifying the installed candidate,
// dedicated trial store, signed price and cleanup schedule. No default offer.
export type TrialQuote = {
  candidate: string
  account: string
  order: string
  hourlyE8: number
  holdE8: number
  expires: number
}
type Buyer = { account: string; uid: string }
const origin = 'prepaid-sandbox'
type Intent = {
  name: string
  state: string | null
  stage: number | null
  paid: number | null
}
function requireProof(value: unknown): asserts value {
  if (!value) throw Error('Prepaid order unavailable')
}
export function prepaidOrder(
  trial: Trial,
  orders: ConsoleDb,
  quote: TrialQuote
) {
  const { account, uid, order } = trial
  const selection = JSON.stringify([
    quote.candidate,
    trial.price,
    trial.usageProduct,
    trial.stripeAccount,
    quote.hourlyE8,
    quote.holdE8,
    quote.expires,
  ])
  function belongs(actor: Buyer) {
    return actor.account === account && actor.uid === uid
  }
  function valid(actor: Buyer) {
    requireProof(
      belongs(actor) &&
        account === quote.account &&
        order === quote.order &&
        Number.isSafeInteger(quote.hourlyE8) &&
        quote.hourlyE8 > 0 &&
        Number.isSafeInteger(quote.holdE8) &&
        quote.holdE8 >= quote.hourlyE8 &&
        quote.holdE8 <= 1818000000 &&
        Number.isSafeInteger(quote.expires) &&
        quote.expires === trial.expires &&
        orders !== trial.trialStore
    )
  }
  async function intent() {
    return orders
      .prepare(
        `SELECT o.agent_name AS name,o.paid_at AS paid,r.stage,r.state FROM checkout_orders o
      LEFT JOIN runner_orders r ON o.id=r.order_id WHERE o.id=? AND o.account_id=? AND o.created_by=?
      AND o.origin=? AND o.request_livemode=0 AND o.price_id=? AND o.selection=? AND o.sku='personal'`
      )
      .bind(order, account, uid, origin, trial.price, selection)
      .first<Intent>()
  }
  return {
    belongs,
    // Only the runner service route calls this. These identifiers locate the
    // provider evidence. They never stand in for payment or a wallet hold.
    async fundingReferences(id: string) {
      if (id !== order) return null
      valid({ account, uid })
      const receipt = await intent()
      if (
        !receipt?.paid ||
        receipt.paid < trial.start ||
        receipt.paid >= trial.expires
      )
        return null
      const row = await trial.trialStore
        .prepare(
          `SELECT t.id,t.account_id,t.created_by,t.price_id,t.session_id,t.commit_id,t.commit_cents,
         t.failed_at,t.paid_at,a.metronome_customer_id AS customer_id,a.metronome_contract_id AS contract_id
         FROM credit_topups t JOIN credit_accounts a ON t.account_id=a.account_id
         WHERE t.id=? AND t.account_id=? AND t.created_by=? AND t.price_id=? AND t.paid_at=?
         AND t.failed_at IS NULL AND t.commit_id IS NOT NULL AND t.price_cents=2000
         AND t.commit_cents>0 AND t.commit_cents<=2000 AND t.session_id IS NOT NULL`
        )
        .bind(order, account, uid, trial.price, receipt.paid)
        .first()
      return row
        ? {
            ...row,
            candidate: quote.candidate,
            hold_e8: quote.holdE8,
            hourly_e8: quote.hourlyE8,
            expires_ms: quote.expires,
            usage_product: trial.usageProduct,
          }
        : null
    },
    async webhook(request: Request) {
      valid({ account, uid })
      const response = await receivePayg(trial, request, async () =>
        Boolean(await intent())
      )
      if (response.status !== 204) return response
      // No cross-store transaction. A lost update is repaired by redelivery
      // of the same signed event. A browser return can never promote a row.
      const grant = await trial.trialStore
        .prepare(
          `SELECT paid_at,commit_cents FROM credit_topups
        WHERE id=? AND account_id=? AND created_by=? AND price_id=? AND paid_at IS NOT NULL
        AND failed_at IS NULL AND commit_id IS NOT NULL AND commit_id<>'' AND price_cents=2000`
        )
        .bind(order, account, uid, trial.price)
        .first<{ paid_at: number; commit_cents: number }>()
      requireProof(
        grant &&
          Number.isSafeInteger(grant.paid_at) &&
          grant.paid_at >= trial.start &&
          grant.paid_at < trial.expires &&
          Number.isSafeInteger(grant.commit_cents) &&
          grant.commit_cents <= 2000 &&
          grant.commit_cents * 1000000 >= quote.holdE8
      )
      await orders
        .prepare(
          `UPDATE checkout_orders SET paid_at=? WHERE id=? AND account_id=? AND created_by=?
        AND origin=? AND request_livemode=0 AND price_id=? AND selection=? AND sku='personal'
        AND paid_at IS NULL AND session_id IS NULL`
        )
        .bind(
          grant.paid_at,
          order,
          account,
          uid,
          origin,
          trial.price,
          selection
        )
        .run()
      requireProof((await intent())?.paid === grant.paid_at)
      return response
    },
    async status(actor: Buyer) {
      valid(actor)
      const current = await intent()
      const claim =
        current && !current.paid
          ? await trial.trialStore
              .prepare(
                'SELECT session_id,paid_at,failed_at FROM credit_topups WHERE id=? AND account_id=? AND created_by=?'
              )
              .bind(order, account, uid)
              .first<{
                session_id: string | null
                paid_at: number | null
                failed_at: number | null
              }>()
          : null
      const state =
        current?.state === 'built'
          ? 'ready'
          : current?.state === 'halted'
            ? 'stopped'
            : current?.paid
              ? 'building'
              : Date.now() >= quote.expires
                ? 'expired'
                : current
                  ? claim?.paid_at ||
                    claim?.failed_at ||
                    Date.now() + 15 * 60000 >= quote.expires
                    ? 'pending'
                    : claim?.session_id
                      ? 'resume'
                      : Date.now() + 46 * 60000 <= quote.expires
                        ? 'recover'
                        : 'stopped'
                  : Date.now() + 46 * 60000 > quote.expires
                    ? 'expired'
                    : 'offer'
      const credit = current?.paid
        ? await trial.trialStore
            .prepare(
              'SELECT commit_cents FROM credit_topups WHERE id=? AND account_id=? AND created_by=? AND paid_at=? AND commit_id IS NOT NULL'
            )
            .bind(order, account, uid, current.paid)
            .first<{ commit_cents: number }>()
        : null
      return {
        creditedCents: credit?.commit_cents ?? null,
        account,
        order,
        hourlyE8: quote.hourlyE8,
        holdE8: quote.holdE8,
        expires: quote.expires,
        state,
        name: current?.name ?? null,
        stage: current?.stage ?? null,
      }
    },
    async start(actor: Buyer, id: string, name: string) {
      valid(actor)
      const previous = await intent()
      requireProof(
        id === order &&
          /^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$/.test(name) &&
          Date.now() >= trial.start &&
          Date.now() + (previous ? 15 : 46) * 60000 <= trial.expires
      )
      // No subscription or general-purpose checkout capability. A signed
      // payment event is the only route from this intent to the runner.
      await orders
        .prepare(
          `INSERT INTO checkout_orders(id,capability_hash,sku,price_id,created_at,origin,account_id,created_by,agent_name,request_id,selection,request_livemode)
        VALUES (?,?,'personal',?,?,?,?,?,?,?,?,0) ON CONFLICT DO NOTHING`
        )
        .bind(
          order,
          crypto.randomUUID(),
          trial.price,
          Date.now(),
          origin,
          account,
          uid,
          name,
          order,
          selection
        )
        .run()
      const stored = await intent()
      requireProof(stored && stored.name === name && stored.paid === null)
      return { order_id: order, url: await beginPayg(trial, actor) }
    },
  }
}
