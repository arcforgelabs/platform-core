// Why a customer left (16 Nov 2026). Stripe keeps a reason and a
// comment on each subscription (cancellation_details). The Stripe customer
// portal asks the customer when they cancel (tofu/stripe portal:
// cancellation_reason, the same eight reasons). This module saves the
// answer into the console database from the webhook, and gives staff a
// short report. cancellationDetails() is for any cancel our own code makes.
//   GET /api/staff/cancel-feedback -> {reasons: [{feedback, label, count}],
//                                      recent: [...]}
import type Stripe from 'stripe'
import { authorize } from './authz'
import type { ConsoleDb, Statement } from './db'
import { json, type Route } from './routes/context'

// Stripe's own values, in the order the cancel step shows them.
export const CANCEL_REASONS = [
  ['too_expensive', 'It costs too much'],
  ['missing_features', 'It does not have a feature I need'],
  ['switched_service', 'I found an alternative'],
  ['unused', 'I do not use it enough'],
  ['too_complex', 'It is difficult to use'],
  ['customer_service', 'Customer service was less than expected'],
  ['low_quality', 'Quality was less than expected'],
  ['other', 'Other reason'],
] as const

export type CancelReason = (typeof CANCEL_REASONS)[number][0]
const KNOWN = new Set<string>(CANCEL_REASONS.map(([value]) => value))
export const COMMENT_MAX = 5000

// The cancellation_details to send with a subscription cancel. Anything not
// in Stripe's list is dropped, so a bad form value never fails the cancel.
export function cancellationDetails(feedback: unknown, comment: unknown) {
  const details: { feedback?: CancelReason; comment?: string } = {}
  if (typeof feedback === 'string' && KNOWN.has(feedback))
    details.feedback = feedback as CancelReason
  if (typeof comment === 'string' && comment.trim())
    details.comment = comment.trim().slice(0, COMMENT_MAX)
  return details
}

// The write for one subscription event, or null when the subscription is
// not cancelled or set to cancel. A later event fills in what an earlier
// one did not have, and never clears it.
export function cancelWrite(
  db: ConsoleDb,
  event: Stripe.Event,
  orderId: string
): Statement | null {
  if (
    event.type !== 'customer.subscription.updated' &&
    event.type !== 'customer.subscription.deleted'
  )
    return null
  const sub = event.data.object as Stripe.Subscription
  const ended = event.type === 'customer.subscription.deleted'
  if (!ended && !sub.cancel_at && !sub.cancel_at_period_end && !sub.canceled_at)
    return null
  const asked = cancellationDetails(
    sub.cancellation_details?.feedback,
    sub.cancellation_details?.comment
  )
  const requested = (sub.canceled_at ?? event.created) * 1000
  return db
    .prepare(
      `INSERT INTO cancel_feedback(subscription_id, order_id, account_id, feedback, comment, reason, requested_at, ended_at, event_id)
       VALUES (?, ?, (SELECT account_id FROM checkout_orders WHERE id = ?), ?, ?, ?, ?, ?, ?)
       ON CONFLICT(subscription_id) DO UPDATE SET
         feedback = COALESCE(excluded.feedback, cancel_feedback.feedback),
         comment = COALESCE(excluded.comment, cancel_feedback.comment),
         reason = COALESCE(excluded.reason, cancel_feedback.reason),
         account_id = COALESCE(cancel_feedback.account_id, excluded.account_id),
         ended_at = COALESCE(cancel_feedback.ended_at, excluded.ended_at),
         event_id = excluded.event_id`
    )
    .bind(
      sub.id,
      orderId,
      orderId,
      asked.feedback ?? null,
      asked.comment ?? null,
      sub.cancellation_details?.reason ?? null,
      requested,
      ended ? (sub.ended_at ?? event.created) * 1000 : null,
      event.id
    )
}

// Staff report. The comments are the customers' own words, so only an
// Owner of the staff account reads them (the same rule as grants).
export const handleCancelFeedback: Route = async (request, ctx) => {
  if (ctx.url.pathname !== '/api/staff/cancel-feedback') return null
  if (!ctx.dir || !ctx.staffAccount || !ctx.data)
    return json({ error: 'not found' }, 404)
  await authorize(ctx.dir, ctx.identity, ctx.staffAccount, 'owners.manage')
  if (request.method !== 'GET')
    return json({ error: 'method not allowed' }, 405)
  const counts = await ctx.data
    .system()
    .prepare(
      'SELECT feedback, count(*) AS count FROM cancel_feedback GROUP BY feedback'
    )
    .all<{ feedback: string | null; count: number }>()
  const by = new Map(counts.results.map((r) => [r.feedback, r.count]))
  const recent = await ctx.data
    .system()
    .prepare(
      'SELECT account_id, feedback, comment, reason, requested_at, ended_at FROM cancel_feedback ORDER BY requested_at DESC LIMIT 50'
    )
    .all()
  return json({
    reasons: [
      ...CANCEL_REASONS.map(([feedback, label]) => ({
        feedback,
        label,
        count: by.get(feedback) ?? 0,
      })),
      { feedback: null, label: 'No answer', count: by.get(null) ?? 0 },
    ],
    recent: recent.results,
  })
}
