// Citadel people actions (staff.ts). Staff help a customer with their team,
// and a staff admin names the Support people.
//   POST   /api/staff/accounts/:id/invites                     {email}
//   POST   /api/staff/accounts/:id/invites/:inviteId/resend
//   PUT    /api/staff/high/accounts/:id/members/:uid/role      {role}
//   GET    /api/staff/support          -> {staff: [{uid, name, email, support}]}
//   PUT    /api/staff/high/support/:uid    (makes a staff member Support)
//   DELETE /api/staff/high/support/:uid
// Each change to a customer account writes an audit row whose action starts
// with "staff.", so the customer's activity shows it as Arc Forge support.
// Removing a person waits on how a member leaves (platform#821): the
// console-accounts key cannot remove a membership yet.
import { audit } from '../audit'
import { HttpError } from '../authz'
import { ConflictError, type Role } from '../keycloak'
import { authorizeStaff, SUPPORT_GROUP } from '../staff'
import { json, type Route } from './context'

const UID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const ACC = 'c[0-9a-hjkmnp-tv-z]{5}'
const PATHS = {
  invites: new RegExp(`^/api/staff/accounts/(${ACC})/invites$`),
  resend: new RegExp(`^/api/staff/accounts/(${ACC})/invites/(${UID})/resend$`),
  role: new RegExp(`^/api/staff/high/accounts/(${ACC})/members/(${UID})/role$`),
  support: /^\/api\/staff\/support$/,
  supporter: new RegExp(`^/api/staff/high/support/(${UID})$`),
}
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,63}$/
const ROLES: readonly Role[] = ['owner', 'admin', 'member']

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const b: unknown = await request.json()
    if (b && typeof b === 'object' && !Array.isArray(b))
      return b as Record<string, unknown>
  } catch {
    /* fall through */
  }
  throw new HttpError(400, 'body must be a JSON object')
}

export const handleStaffPeople: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  const match = Object.entries(PATHS)
    .map(([name, re]) => [name, path.match(re)] as const)
    .find(([, m]) => m)
  if (!match) return null
  const [name, m] = match
  const key = `${request.method} ${name}`
  const staff = (action: Parameters<typeof authorizeStaff>[3]) =>
    authorizeStaff(ctx.dir, ctx.staffAccount, ctx.identity, action)
  // The Arc Forge account's members are the staff roster: its team changes
  // go through the roster or its own team page, never through Citadel.
  const customer = (id: string) => {
    if (id === ctx.staffAccount)
      throw new ConflictError('Change the Arc Forge team on its own page')
    return id
  }

  switch (key) {
    case 'POST invites': {
      await staff('staff.invite')
      const id = customer(m![1])
      const email = String((await body(request)).email ?? '')
        .trim()
        .toLowerCase()
      if (!EMAIL.test(email)) throw new HttpError(400, 'enter a valid email')
      await ctx.dir!.invite(id, email)
      await audit(ctx, id, 'staff.member.invite', email)
      return json({ ok: true }, 202)
    }

    case 'POST resend': {
      await staff('staff.invite')
      const id = customer(m![1])
      await ctx.dir!.resendInvite(id, m![2])
      await audit(ctx, id, 'staff.member.invite.resend', m![2])
      return json({ ok: true }, 202)
    }

    case 'PUT role': {
      await staff('staff.roles')
      const id = customer(m![1])
      const role = (await body(request)).role
      if (!ROLES.includes(role as Role))
        throw new HttpError(400, 'unknown role')
      await ctx.dir!.setRole(id, m![2], role as Role)
      await audit(ctx, id, 'staff.role.set', `${m![2]} ${role}`)
      return json({ ok: true })
    }

    case 'GET support': {
      await staff('staff.read')
      const all = ctx.staffAccount!
      const [members, support] = await Promise.all([
        ctx.dir!.members(all),
        ctx.dir!.groupMemberIds(all, SUPPORT_GROUP),
      ])
      const on = new Set(support)
      return json({
        staff: members.map((p) => ({
          uid: p.uid,
          name: p.name,
          email: p.email,
          admin: p.role === 'owner',
          support: on.has(p.uid),
        })),
      })
    }

    case 'PUT supporter':
    case 'DELETE supporter': {
      await staff('staff.support.manage')
      const all = ctx.staffAccount!
      const uid = m![1]
      const role = await ctx.dir!.roleOf(all, uid)
      if (!role) throw new HttpError(404, 'not on the staff roster')
      if (role === 'owner')
        throw new ConflictError('A staff admin is not also Support')
      const on = request.method === 'PUT'
      await ctx.dir!.setInGroup(all, uid, SUPPORT_GROUP, on)
      await audit(
        ctx,
        all,
        on ? 'staff.support.add' : 'staff.support.remove',
        uid
      )
      return json({ ok: true })
    }

    default:
      return json({ error: 'method not allowed' }, 405)
  }
}
