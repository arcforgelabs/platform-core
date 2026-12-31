// Citadel account search and the account card (staff.ts: staff.read).
//   GET /api/staff/accounts?q=<account ID | box ID | person ID | email | name>
//       -> {accounts: [{id, name}], complete}
//   GET /api/staff/accounts/<account ID>
//       -> {account, members, invitations, boxes, orders, activity}
// Both only read. Keycloak stays the authority for members and roles; the
// box list is the KV "claws" record; orders and activity come from D1.
import { HttpError } from '../authz'
import { parseClaws } from '../claws'
import type { AccountRef } from '../keycloak'
import { authorizeStaff } from '../staff'
import { json, type Route } from './context'
import { reefRequest } from './reef-rpc'

const SEARCH = '/api/staff/accounts'
const CARD = /^\/api\/staff\/accounts\/(c[0-9a-hjkmnp-tv-z]{5})$/
const ACCOUNT_ID = /^c[0-9a-hjkmnp-tv-z]{5}$/
const BOX_ID = /^[bc][0-9a-hjkmnp-tv-z]{5}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// A person's ID: the support desk's page asks with a ticket's contact.
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const handleStaffAccounts: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  // Cross-account job access only after the live support membership check.
  if (path === '/api/staff/reef-diagnostics')
    return reefRequest(request, ctx, () => ctx.data!.system())
  const card = CARD.exec(path)
  if (path !== SEARCH && !card) return null
  await authorizeStaff(ctx.dir, ctx.staffAccount, ctx.identity, 'staff.read')
  const dir = ctx.dir!
  if (request.method !== 'GET')
    return json({ error: 'method not allowed' }, 405)

  if (!card) {
    const q = (ctx.url.searchParams.get('q') ?? '').trim()
    if (q.length < 2 || q.length > 254)
      throw new HttpError(400, 'Give 2 to 254 letters to look for')
    const id = q.toLowerCase()
    const found = new Map<string, AccountRef>()
    let complete = true
    if (ACCOUNT_ID.test(id) || BOX_ID.test(id)) {
      // A c-ID can name an account or a box: look for both.
      const box = parseClaws(await ctx.claws.get('claws')).find(
        (r) => r.name === id && r.account
      )
      for (const accountId of [id, box?.account]) {
        if (!accountId || found.has(accountId)) continue
        const account = await dir.account(accountId)
        if (account) found.set(account.id, account)
      }
    } else if (UID.test(id)) {
      for (const a of await dir.membershipsOf(id)) found.set(a.id, a)
    } else if (EMAIL.test(q)) {
      const result = await dir.accountsWithEmail(id)
      for (const a of result.accounts) found.set(a.id, a)
      complete = result.complete
    } else {
      for (const a of await dir.accountsNamed(q)) found.set(a.id, a)
    }
    return json({ accounts: [...found.values()], complete })
  }

  const accountId = card[1]
  const account = await dir.account(accountId)
  if (!account) throw new HttpError(404, 'no such account')
  const [members, invitations, records] = await Promise.all([
    dir.members(accountId),
    dir.invitations(accountId),
    ctx.claws.get('claws'),
  ])
  const boxes = parseClaws(records)
    .filter((r) => r.account === accountId)
    .map((r) => ({
      id: r.name,
      label: r.label,
      hostname: r.hostname,
      status: r.status ?? null,
      version: r.version ?? null,
    }))
  let orders: unknown[] = []
  let activity: unknown[] = []
  if (ctx.data) {
    const [o, a] = await ctx.data.system().batch([
      ctx.data
        .system()
        .prepare(
          `SELECT id, sku, agent_name, origin, created_at, paid_at
             FROM checkout_orders WHERE account_id = ?
            ORDER BY created_at DESC LIMIT 20`
        )
        .bind(accountId),
      ctx.data
        .system()
        .prepare(
          `SELECT actor_uid, action, target, at FROM account_audit
            WHERE account_id = ? ORDER BY at DESC, id DESC LIMIT 20`
        )
        .bind(accountId),
    ])
    orders = o.results
    activity = a.results
  }
  return json({ account, members, invitations, boxes, orders, activity })
}
