// The account's Activity list (Citadel step 4: the owner picked "customers see
// staff actions"). GET /api/accounts/:id/activity -> {activity: [...]}
// The last 50 audit rows, newest first, for the account's Owners and Admins.
// A change made by Arc Forge staff shows as "Arc Forge support" with the
// staff member's first name, so the customer always sees when we acted.
import { ACCOUNT_ID } from '../access'
import { authorize, blockedFrom } from '../authz'
import { json, type Route } from './context'

const PATH = /^\/api\/accounts\/([a-z0-9]{6})\/activity$/
// Staff-only routes that wrote their rows before Citadel named staff rows
// "staff.*" (routes/grants.ts, routes/adoptions.ts).
const STAFF_ACTIONS = new Set(['grant.set', 'grant.remove', 'order.adopt'])
// Rows only staff routes write: "staff.*", and "support.staff.*" from the
// staff ticket routes (routes/tickets.ts). These are staff rows even when the
// staff person is also a member of this account.
const STAFF_ROW = /^(support\.)?staff\./

const BOX_TARGET = /^([bc][0-9a-hjkmnp-tv-z]{5})(?:\/|$)/

type Row = { actor_uid: string; action: string; target: string; at: number }

export const handleActivity: Route = async (request, ctx) => {
  const m = PATH.exec(ctx.url.pathname)
  if (!m) return null
  const id = m[1]
  if (!ACCOUNT_ID.test(id) || !ctx.dir) return json({ error: 'not found' }, 404)
  const role = await authorize(ctx.dir, ctx.identity, id, 'members.invite')
  if (request.method !== 'GET')
    return json({ error: 'method not allowed' }, 405)
  if (!ctx.data) return json({ activity: [] })
  const db = await ctx.data.forAccount(id)
  const rows = (
    await db
      .prepare(
        'SELECT actor_uid, action, target, at FROM account_audit WHERE account_id = ? ORDER BY at DESC, id DESC LIMIT 50'
      )
      .bind(id)
      .all<Row>()
  ).results
  // Rows about a box the caller is blocked from are gone for them, like the
  // box (authz.ts). A box row's target starts with the box ID.
  const hidden = new Set<string>()
  if (role !== 'owner')
    for (const box of new Set(rows.map((r) => r.target.match(BOX_TARGET)?.[1])))
      if (box && (await blockedFrom(ctx.dir, id, box, ctx.identity.uid)))
        hidden.add(box)
  const names = new Map<string, string>()
  for (const p of await ctx.dir.members(id)) names.set(p.uid, p.name)
  const staff = new Map<string, string>()
  if (ctx.staffAccount && ctx.staffAccount !== id)
    for (const p of await ctx.dir.members(ctx.staffAccount))
      staff.set(p.uid, p.name.split(' ')[0])
  return json({
    activity: rows
      .filter((r) => !hidden.has(r.target.match(BOX_TARGET)?.[1] ?? ''))
      .map((r) => {
        const byStaff =
          STAFF_ROW.test(r.action) ||
          STAFF_ACTIONS.has(r.action) ||
          (staff.has(r.actor_uid) && !names.has(r.actor_uid))
        const who = byStaff
          ? `Arc Forge support${staff.get(r.actor_uid) ? ` (${staff.get(r.actor_uid)})` : ''}`
          : (names.get(r.actor_uid) ?? 'A former member')
        // A person's ID in the target reads as their name.
        const target = r.target.replace(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
          (uid) => names.get(uid) ?? uid
        )
        return {
          at: r.at,
          action: r.action.replace(STAFF_ROW, '$1'),
          target,
          by: who,
          staff: byStaff,
        }
      }),
  })
}
