// Account model, Part 2 (account roles, platform#821): the team list,
// invites, role changes and removal. Every route checks the caller's live
// role first (authz.ts); the UI only hides buttons.
//
//   GET    /api/accounts/:id/team
//   POST   /api/accounts/:id/invites                  {email}
//   DELETE /api/accounts/:id/invites/:inviteId
//   POST   /api/accounts/:id/invites/:inviteId/resend
//   PUT    /api/accounts/:id/members/:uid/role        {role}
//   DELETE /api/accounts/:id/members/:uid
//   PUT    /api/accounts/:id/signin-rule              {rule}
import { ACCOUNT_ID } from '../access'
import { audit } from '../audit'
import { HttpError, authorize, blockedPath, mayRemove } from '../authz'
import { parseClaws } from '../claws'
import {
  ConflictError,
  SIGNIN_RULES,
  type Role,
  type SigninRule,
} from '../keycloak'
import { memberGrants, type GrantPolicy } from '../pg/member-grants'
import { queueUsers } from './boxes'
import { json, type Route, type RouteContext } from './context'

const UID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const PATHS = {
  team: new RegExp('^/api/accounts/([a-z0-9]{6})/team$'),
  invites: new RegExp('^/api/accounts/([a-z0-9]{6})/invites$'),
  invite: new RegExp(`^/api/accounts/([a-z0-9]{6})/invites/(${UID})$`),
  resend: new RegExp(`^/api/accounts/([a-z0-9]{6})/invites/(${UID})/resend$`),
  access: new RegExp(`^/api/accounts/([a-z0-9]{6})/members/(${UID})/access$`),
  role: new RegExp(`^/api/accounts/([a-z0-9]{6})/members/(${UID})/role$`),
  member: new RegExp(`^/api/accounts/([a-z0-9]{6})/members/(${UID})$`),
  signin: new RegExp('^/api/accounts/([a-z0-9]{6})/signin-rule$'),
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

// The account's boxes from the box list (Part 3 writes `account` there).
async function boxesOf(ctx: RouteContext, accountId: string) {
  const all = parseClaws(await ctx.claws.get('claws')) as unknown as {
    name: string
    label: string
    account?: string
  }[]
  return all
    .filter((b) => b.account === accountId)
    .map((b) => ({ id: b.name, label: b.label }))
}

// Role changes affect inherited access on every computer. The runner
// reads the current directory when processing each refresh.
async function syncMembers(ctx: RouteContext, id: string) {
  if (!ctx.queue) return
  await Promise.all(
    (await boxesOf(ctx, id)).map((box) => queueUsers(ctx, id, box.id))
  )
}

// Only the release integration may supply this verified server dependency.
type TeamContext = RouteContext & { grantPolicy?: GrantPolicy }
// Retire the previous assignment before a role transition. A
// failed directory update can leave less access, never restore a past grant.
async function retire(ctx: TeamContext, id: string, uid: string, next: Role) {
  if (!ctx.grantPolicy || id === ctx.staffAccount) return
  if (!ctx.data || !ctx.dir) throw new HttpError(404, 'not found')
  const grants = memberGrants(ctx.data, ctx.dir, ctx.grantPolicy)
  await grants.reconcileRole(ctx.identity, id, uid)
  const current = await ctx.dir.roleOf(id, uid)
  if (!current) throw new HttpError(404, 'not found')
  // Owners have no editable computer assignment.
  if (current === 'owner' || current === next) return
  return grants.beginRoleChange(ctx.identity, id, uid)
}

// The directory change is already committed. One unavailable downstream
// owner must not prevent the other owners from receiving the change.
async function changed(ctx: TeamContext, id: string, uid: string, role?: Role) {
  const action = role ? 'role.set' : 'member.remove'
  const target = role ? uid + ' ' + role : uid
  if (!ctx.grantPolicy) {
    await audit(ctx, id, action, target)
    await syncMembers(ctx, id)
    return json({ ok: true })
  }
  const results = await Promise.allSettled([
    audit(ctx, id, action, target),
    syncMembers(ctx, id),
    Promise.resolve().then(() => ctx.grantPolicy?.revoke(id, uid)),
  ])
  if (results.some((r) => r.status === 'rejected')) {
    return json({ ok: true, reconciliationPending: true }, 202)
  }
  return json({ ok: true })
}
async function team(ctx: TeamContext, id: string) {
  const dir = ctx.dir!
  const role = await authorize(dir, ctx.identity, id, 'members.read')
  const members = await dir.members(id)
  // Everyone on the team sees the rule that applies to them.
  const signinRule = await dir.signinRule(id)
  if (role === 'member') {
    // A User sees who is on the team, not their addresses or invites.
    return json({
      role,
      signinRule,
      members: members.map((m) => ({ uid: m.uid, name: m.name, role: m.role })),
      boxes: [],
      seatsIncluded: null,
    })
  }
  // A box the caller is blocked from is gone for them (authz.ts).
  const all = await boxesOf(ctx, id)
  const blockedOf = new Map<string, string[]>()
  for (const b of all)
    blockedOf.set(b.id, await dir.groupMemberIds(id, blockedPath(b.id)))
  const boxes = all.filter(
    (b) => role === 'owner' || !blockedOf.get(b.id)!.includes(ctx.identity.uid!)
  )
  const onBox = new Map<string, string[]>()
  const noAccess = new Map<string, string[]>()
  for (const b of boxes) {
    for (const u of await dir.boxUsers(id, b.id))
      onBox.set(u.uid, [...(onBox.get(u.uid) ?? []), b.id])
    for (const uid of blockedOf.get(b.id)!)
      noAccess.set(uid, [...(noAccess.get(uid) ?? []), b.id])
  }
  const invites = await dir.invitations(id)
  return json({
    versionedGrants:
      ctx.grantPolicy && ctx.data && id !== ctx.staffAccount ? true : undefined,
    staffRoster: ctx.staffAccount === id || undefined,
    role,
    signinRule,
    members: [
      ...members.map((m) => ({
        ...m,
        boxes: onBox.get(m.uid) ?? [],
        blockedFrom: noAccess.get(m.uid) ?? [],
      })),
      ...invites.map((i) => ({
        inviteId: i.id,
        uid: null,
        email: i.email,
        name: i.email,
        role: 'member' as const,
        boxes: [],
        invited: true,
        sentAt: i.sentAt,
      })),
    ],
    boxes,
    seatsIncluded: null,
  })
}

// The Arc Forge account's members are the staff roster (tofu/keycloak
// internal.tf), put back at each apply. An invite or a removal here would
// be undone, so refuse it and say where staff join.
function staffRoster(ctx: RouteContext, id: string) {
  if (ctx.staffAccount && id === ctx.staffAccount)
    throw new ConflictError('Staff join and leave by the staff roster')
}

export const handleTeam: Route = async (request, ctx: TeamContext) => {
  const path = ctx.url.pathname
  if (!path.startsWith('/api/accounts/')) return null
  const match = Object.entries(PATHS)
    .map(([name, re]) => [name, path.match(re)] as const)
    .find(([, m]) => m)
  if (!match) return null
  const [name, m] = match
  const id = m![1]
  if (!ACCOUNT_ID.test(id) || !ctx.dir) return json({ error: 'not found' }, 404)
  const dir = ctx.dir
  const me = ctx.identity
  const key = `${request.method} ${name}`

  switch (key) {
    case 'GET team':
      return team(ctx, id)

    case 'GET access':
    case 'PUT access': {
      if (!ctx.grantPolicy || !ctx.data || id === ctx.staffAccount)
        throw new HttpError(404, 'not found')
      const grants = memberGrants(ctx.data, dir, ctx.grantPolicy)
      const uid = m![2]
      if (request.method === 'GET') return json(await grants.get(me, id, uid))
      const input = await body(request)
      if (
        typeof input.expectedRevision !== 'string' ||
        !input.assignment ||
        Object.keys(input).length !== 2
      )
        throw new HttpError(400, 'send an assignment and revision')
      try {
        const result = await grants.save(
          me,
          id,
          uid,
          input.expectedRevision,
          input.assignment
        )
        return json(result, result.revocationPending ? 202 : 200)
      } catch (error) {
        if (error instanceof ConflictError)
          return json(
            { error: 'conflict', latest: await grants.get(me, id, uid) },
            409
          )
        throw error
      }
    }

    case 'POST invites': {
      await authorize(dir, me, id, 'members.invite')
      staffRoster(ctx, id)
      const email = String((await body(request)).email ?? '')
        .trim()
        .toLowerCase()
      if (!EMAIL.test(email)) throw new HttpError(400, 'enter a valid email')
      await dir.invite(id, email)
      await audit(ctx, id, 'member.invite', email)
      return json({ ok: true }, 202)
    }

    case 'DELETE invite': {
      await authorize(dir, me, id, 'members.invite')
      await dir.cancelInvite(id, m![2])
      await audit(ctx, id, 'member.invite.cancel', m![2])
      return json({ ok: true })
    }

    case 'POST resend': {
      await authorize(dir, me, id, 'members.invite')
      await dir.resendInvite(id, m![2])
      await audit(ctx, id, 'member.invite.resend', m![2])
      return json({ ok: true }, 202)
    }

    case 'PUT role': {
      // Any change to an Owner or an Admin needs a live Owner; a User
      // stays a User unless an Owner says so. So every role change is
      // Owner only.
      await authorize(dir, me, id, 'owners.manage')
      const role = (await body(request)).role
      if (!ROLES.includes(role as Role))
        throw new HttpError(400, 'unknown role')
      let finish: Awaited<ReturnType<typeof retire>>
      if (ctx.grantPolicy) {
        if (me.uid === m![2]) throw new HttpError(403, 'forbidden')
        finish = await retire(ctx, id, m![2], role as Role)
      }
      const uid = m![2]
      try {
        if (ctx.grantPolicy) await authorize(dir, me, id, 'owners.manage')
        await dir.setRole(id, uid, role as Role)
      } catch (error) {
        if (!finish) throw error
        // A lost response can follow a committed directory update. Re-read
        // without replaying it. Never reinstate the retired assignment.
        const observed = await dir.roleOf(id, uid)
        if (observed !== role) {
          await Promise.allSettled([
            ctx.grantPolicy!.revoke(id, uid),
            syncMembers(ctx, id),
            audit(ctx, id, 'role.unconfirmed', uid),
          ])
          await finish()
          throw error
        }
      }
      const response = await changed(ctx, id, uid, role as Role)
      try {
        await finish?.()
      } catch {
        return json({ ok: true, reconciliationPending: true }, 202)
      }
      return response
    }

    case 'DELETE member': {
      const caller = await authorize(dir, me, id, 'members.remove')
      staffRoster(ctx, id)
      const target = await dir.roleOf(id, m![2])
      if (!target) throw new HttpError(404, 'not found')
      if (!mayRemove(caller, target)) throw new HttpError(403, 'forbidden')
      // Keycloak's console role cannot remove membership (#821). Do not
      // mutate grants on an attempt to invoke an unavailable operation.
      if (ctx.grantPolicy) return json({ error: 'unavailable' }, 501)
      await dir.removeMember(id, m![2])
      return changed(ctx, id, m![2])
    }

    case 'PUT signin': {
      // The Owner picks the account's rule; Keycloak enforces it. Arc
      // Forge enforces nothing on customers (13 Nov 2026).
      await authorize(dir, me, id, 'signin.manage')
      const rule = (await body(request)).rule
      if (!SIGNIN_RULES.includes(rule as SigninRule))
        throw new HttpError(400, 'unknown rule')
      await dir.setSigninRule(id, rule as SigninRule)
      await audit(ctx, id, 'signin.rule.set', String(rule))
      return json({ ok: true })
    }

    default:
      return json({ error: 'method not allowed' }, 405)
  }
}
