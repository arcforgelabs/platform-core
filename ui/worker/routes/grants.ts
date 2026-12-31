// Grants: what an account may buy at a discount (13 Nov 2026). The
// table is migrations/0007_account_grants.sql; checkout.ts reads it when an
// order is made and puts the promotion's coupon on the Stripe session.
//   GET    /api/staff/accounts/:id/grants -> {grants: [{sku, promotion, ...}]}
//   PUT    /api/staff/high/accounts/:id/grants/:sku {promotion} -> 200
//   DELETE /api/staff/high/accounts/:id/grants/:sku -> 200
// A grant waives real money, so only a staff admin may read one, and a
// change is a big action on the step-up path (staff.ts). Every change is an
// audit row.
import { audit } from '../audit'
import { HttpError } from '../authz'
import { coupons } from '../checkout'
import { authorizeStaff } from '../staff'
import { json, type Route } from './context'

const ACCOUNT_ID = /^c[0-9a-hjkmnp-tv-z]{5}$/
const NAME = /^[a-z][a-z0-9-]{0,39}$/

export const handleGrants: Route = async (request, ctx) => {
  const match =
    /^\/api\/staff\/(high\/)?accounts\/([^/]+)\/grants(?:\/([^/]+))?$/.exec(
      ctx.url.pathname
    )
  if (!match) return null
  const [, high, accountId, sku] = match
  // An outsider learns nothing: no staff account, no directory or not its
  // Owner are all "not found" or "forbidden" from authorize.
  if (!ctx.dir || !ctx.staffAccount || !ctx.data)
    return json({ error: 'not found' }, 404)
  // A read on the plain path; a change only on the step-up path.
  await authorizeStaff(
    ctx.dir,
    ctx.staffAccount,
    ctx.identity,
    high ? 'staff.grants' : 'staff.grants.read'
  )
  if (!ACCOUNT_ID.test(accountId)) throw new HttpError(404, 'not found')
  if (!high) {
    if (sku !== undefined || request.method !== 'GET')
      return json({ error: 'method not allowed' }, 405)
    const rows = await ctx.data
      .system()
      .prepare(
        'SELECT sku, promotion, granted_by, granted_at FROM account_grants WHERE account_id = ? ORDER BY sku'
      )
      .bind(accountId)
      .all()
    return json({ grants: rows.results })
  }
  if (sku === undefined || !NAME.test(sku))
    throw new HttpError(404, 'not found')
  if (request.method === 'DELETE') {
    await ctx.data
      .system()
      .prepare('DELETE FROM account_grants WHERE account_id = ? AND sku = ?')
      .bind(accountId, sku)
      .run()
    await audit(ctx, accountId, 'grant.remove', sku)
    return json({ ok: true })
  }
  if (request.method !== 'PUT')
    return json({ error: 'method not allowed' }, 405)
  let input: unknown
  try {
    input = await request.json()
  } catch {
    input = null
  }
  const promotion =
    input && typeof input === 'object'
      ? (input as Record<string, unknown>).promotion
      : null
  if (
    typeof promotion !== 'string' ||
    !NAME.test(promotion) ||
    Object.keys(input as object).length !== 1
  )
    throw new HttpError(400, 'Give one promotion name')
  // Only a promotion tofu/stripe made a coupon for, and only for a product
  // that promotion covers.
  const known = coupons(ctx.checkout ?? {})[promotion]
  if (!known || !known.products.includes(sku))
    throw new HttpError(400, 'That promotion does not cover this product')
  await ctx.data
    .system()
    .prepare(
      'INSERT INTO account_grants (account_id, sku, promotion, granted_by, granted_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id, sku) DO UPDATE SET promotion = excluded.promotion, granted_by = excluded.granted_by, granted_at = excluded.granted_at'
    )
    .bind(accountId, sku, promotion, ctx.identity.uid ?? '', Date.now())
    .run()
  await audit(ctx, accountId, 'grant.set', sku + ' ' + promotion)
  return json({ ok: true })
}
