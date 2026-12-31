// Adoptions: a customer who paid outside the console (a hand-made Stripe
// price, 23 Nov 2026) gets the same account, order and box as a
// console buyer.
//   GET  /api/staff/adoptions -> {adoptions: [{order_id, account_id, ...}]}
//   POST /api/staff/adoptions {subscription_id, agent_name, sku, and
//        either email + account_name (a new account) or account_id (an
//        account that has an Owner)} -> 201 {order_id, account_id, stripe}
// The result is a normal order: the runner builds it, and the customer's
// console shows and bills it like a self-serve purchase.
// Only a staff admin, after the step-up, may adopt: an adoption makes an
// account and an order (staff.ts). It moves no money and writes nothing in Stripe.
//
// What happens next:
// 1. Keycloak invites the email (createAccountFor). The box does not wait
//    for them (24 Nov 2026): the runner builds as soon as Stripe
//    shows the link. The person who joins with that checked email becomes
//    the account's Owner at their first console visit, and
//    claimAdoptedOrders below names them as the buyer and puts them in the
//    box's administer group. Cloudflare Access still guards the box.
// 2. A staff member sets two values in the Stripe dashboard, from the
//    answer's `stripe` field: the subscription's metadata order_id, and the
//    hand-made price's metadata sku. The console key cannot write them.
// 3. The order runner builds only when Stripe shows both and a paid
//    invoice, and Keycloak shows the buyer as Owner, or, with no buyer yet,
//    that staff made the account for a named Owner email (verify_order).
//    So a wrong adoption builds nothing, and nobody else gets the box.
import { audit } from '../audit'
import { HttpError } from '../authz'
import { readSubscription, Rejection } from '../checkout'
import type { ConsoleDb } from '../db'
import type { AccountsDirectory } from '../keycloak'
import { authorizeStaff } from '../staff'
import { accountName } from './accounts'
import { json, type Route } from './context'

const ORIGIN = 'staff-adoption'
const AGENT = /^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$/
const SKU = /^[a-z][a-z0-9-]{0,39}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ACCOUNT_ID = /^c[0-9a-hjkmnp-tv-z]{5}$/
const FIELDS = [
  'subscription_id',
  'email',
  'account_name',
  'account_id',
  'agent_name',
  'sku',
]

// The list is a read; an adoption is a staff big action, so it goes through
// the step-up path (staff.ts).
const LIST = '/api/staff/adoptions'
const ADOPT = '/api/staff/high/adoptions'

export const handleAdoptions: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  if (path !== LIST && path !== ADOPT) return null
  if (!ctx.dir || !ctx.staffAccount || !ctx.data || !ctx.checkout)
    return json({ error: 'not found' }, 404)
  if (path === LIST) {
    await authorizeStaff(ctx.dir, ctx.staffAccount, ctx.identity, 'staff.read')
    if (request.method !== 'GET')
      return json({ error: 'method not allowed' }, 405)
    const rows = await ctx.data
      .system()
      .prepare(
        `SELECT o.id AS order_id, o.account_id, o.sku, o.agent_name,
                CASE WHEN o.created_by IS NOT NULL THEN 1 ELSE 0 END AS owner_joined, o.paid_at,
                e.subscription_id, r.state, r.box_id
           FROM checkout_orders o
           JOIN stripe_events e ON e.event_id = 'adopt_' || o.id
           LEFT JOIN runner_orders r ON r.order_id = o.id
          WHERE o.origin = ? ORDER BY o.created_at`
      )
      .bind(ORIGIN)
      .all()
    return json({ adoptions: rows.results })
  }
  await authorizeStaff(
    ctx.dir,
    ctx.staffAccount,
    ctx.identity,
    'staff.boxes.build'
  )
  if (request.method !== 'POST')
    return json({ error: 'method not allowed' }, 405)
  let input: Record<string, unknown>
  try {
    input = (await request.json()) as Record<string, unknown>
  } catch {
    throw new HttpError(400, 'Send JSON')
  }
  if (
    !input ||
    typeof input !== 'object' ||
    Object.keys(input).some((k) => !FIELDS.includes(k))
  )
    throw new HttpError(400, 'Only ' + FIELDS.join(', '))
  const email =
    typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  const name = accountName(input.account_name)
  const agent =
    typeof input.agent_name === 'string' ? input.agent_name.trim() : ''
  const sku = typeof input.sku === 'string' ? input.sku : ''
  const subId =
    typeof input.subscription_id === 'string' ? input.subscription_id : ''
  const existing =
    typeof input.account_id === 'string' ? input.account_id : null
  if (existing !== null) {
    if (
      !ACCOUNT_ID.test(existing) ||
      'email' in input ||
      'account_name' in input
    )
      throw new HttpError(400, 'Give an account ID, or an email and a name')
  } else {
    if (!EMAIL.test(email) || email.length > 254)
      throw new HttpError(400, 'Give one email address')
    if (!name) throw new HttpError(400, 'Give an account name')
  }
  if (!AGENT.test(agent))
    throw new HttpError(
      400,
      'Name the agent with 1 to 40 letters, digits, spaces or dashes'
    )
  if (!SKU.test(sku)) throw new HttpError(400, 'Give a product')

  let sub
  try {
    sub = await readSubscription(ctx.checkout, subId)
  } catch (e) {
    if (e instanceof Rejection) return json({ error: e.message }, e.status)
    throw e
  }
  if (!sub.active) return json({ error: 'The subscription is not active' }, 409)
  if (sub.items !== 1 || sub.quantity !== 1)
    return json({ error: 'The subscription must hold one price, once' }, 409)
  // One subscription, one order: a second adoption, or a console order,
  // already owns it.
  const taken = await ctx.data
    .system()
    .prepare(
      'SELECT order_id FROM stripe_events WHERE subscription_id = ? LIMIT 1'
    )
    .bind(sub.id)
    .first<{ order_id: string }>()
  if (taken || sub.orderId)
    return json({ error: 'The subscription already belongs to an order' }, 409)

  // An existing account: its first Owner is the buyer at once, so the
  // runner can build as soon as Stripe shows the link. A new account: the
  // invited person becomes Owner and buyer when they join.
  let account: { id: string }
  let buyer: string | null = null
  if (existing !== null) {
    const owner = (await ctx.dir.members(existing)).find(
      (m) => m.role === 'owner'
    )
    if (!owner) return json({ error: 'The account has no Owner yet' }, 409)
    account = { id: existing }
    buyer = owner.uid
  } else account = await ctx.dir.createAccountFor(email, name!)
  const orderId = crypto.randomUUID()
  const now = Date.now()
  await ctx.data.system().batch([
    ctx.data
      .system()
      .prepare(
        'INSERT INTO checkout_orders (id, capability_hash, sku, price_id, created_at, origin, account_id, created_by, agent_name, account_name, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        orderId,
        ORIGIN,
        sku,
        sub.priceId,
        now,
        ORIGIN,
        account.id,
        buyer,
        agent,
        existing === null ? name : null,
        sub.paid ? now : null
      ),
    ctx.data
      .system()
      .prepare(
        'INSERT INTO stripe_events (event_id, order_id, subscription_id, received_at) VALUES (?, ?, ?, ?)'
      )
      .bind('adopt_' + orderId, orderId, sub.id, now),
  ])
  await audit(ctx, account.id, 'order.adopt', orderId + ' ' + sub.id)
  return json(
    {
      order_id: orderId,
      account_id: account.id,
      stripe: {
        subscription: { id: sub.id, metadata: { order_id: orderId } },
        price: { id: sub.priceId, metadata: { sku } },
      },
    },
    201
  )
}

// At the Owner's console visit (/api/me): an adopted order of an account
// they own, with no buyer yet, takes them as its buyer, and they administer
// its box. The box may already be built (the runner does not wait for
// them), or not yet: then the runner's stage 6 reads the buyer from the
// order and adds them itself. setBoxUser makes the box groups if missing.
export async function claimAdoptedOrders(
  db: ConsoleDb | undefined,
  uid: string,
  accounts: { id: string; role: string }[],
  dir?: Pick<AccountsDirectory, 'setBoxUser'> | null
): Promise<void> {
  if (!db) return
  const owned = accounts.filter((a) => a.role === 'owner')
  for (const a of owned) {
    const open = await db
      .prepare(
        `SELECT o.id AS order_id, r.box_id FROM checkout_orders o
           LEFT JOIN runner_orders r ON r.order_id = o.id
          WHERE o.account_id = ? AND o.origin = ? AND o.created_by IS NULL`
      )
      .bind(a.id, ORIGIN)
      .all<{ order_id: string; box_id: string | null }>()
    if (!open.results.length) continue
    // The box first: if Keycloak fails, the order keeps no buyer and the
    // next visit tries again. /api/me itself still answers.
    try {
      for (const o of open.results)
        if (dir && o.box_id)
          await dir.setBoxUser(a.id, o.box_id, uid, 'administer')
    } catch {
      continue
    }
    await db
      .prepare(
        'UPDATE checkout_orders SET created_by = ? WHERE account_id = ? AND origin = ? AND created_by IS NULL'
      )
      .bind(uid, a.id, ORIGIN)
      .run()
  }
}
