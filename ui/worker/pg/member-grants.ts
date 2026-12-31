import type { Identity } from '../access'
import { authorize, HttpError, mayBlock, type Role } from '../authz'
import type { ConsoleData, ConsoleDb } from '../db'
import { ConflictError, type AccountsDirectory } from '../keycloak'
import type { Assignment, GrantSnapshot } from './access'

type Level = Extract<Assignment, { mode: 'all' }>['defaultLevel']
type Inventory = Omit<GrantSnapshot, 'grantRevision' | 'assignment'> & {
  // Stable for this membership only. A re-invite gets a different ID.
  membershipId: string
  organisationRole: Role
}
export type GrantPolicy = {
  inventory(account: string, uid: string): Promise<Inventory | null>
  // The manager must be entitled to administer every computer, including future ones.
  management(
    account: string,
    actor: string,
    member: string
  ): Promise<{
    allowed: readonly Level[]
    computers: { id: string; label: string; agents: string[] }[]
  } | null>
  revoke(account: string, member: string): Promise<void>
}

type Row = {
  revision: string
  organisation_role: Role
  membership_id: string
  changed_at: number
  assignment: string | null
}

// A role transition owns the next append until the directory acknowledges it.
const changingRole = 'role-change-pending'
async function append(
  db: ConsoleDb,
  account: string,
  member: string,
  identity: Identity,
  target: Role,
  inv: Inventory,
  revision: string,
  serialized: string | null
) {
  // A revision has at most one successor. This one insert atomically
  // records role, assignment, actor and audit time even on D1.
  const next = crypto.randomUUID()
  const saved = await db
    .prepare(
      `INSERT INTO member_grants
        (account_id,member_id,revision,previous_revision,membership_id,actor_id,organisation_role,assignment,changed_at)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,member_id,previous_revision) DO NOTHING
        RETURNING revision`
    )
    .bind(
      account,
      member,
      next,
      revision,
      inv.membershipId,
      identity.uid,
      target,
      serialized,
      Date.now()
    )
    .first<Row>()
  if (!saved)
    throw new ConflictError('Reload the current access before saving.')

  return next
}

async function current(db: ConsoleDb, account: string, member: string) {
  return db
    .prepare(
      `SELECT revision, organisation_role, membership_id, assignment, changed_at
    FROM member_grants g WHERE account_id = ? AND member_id = ?
    AND NOT EXISTS (SELECT 1 FROM member_grants next
      WHERE next.account_id = g.account_id AND next.member_id = g.member_id
      AND next.previous_revision = g.revision)`
    )
    .bind(account, member)
    .first<Row>()
}

function effective(row: Row | null, inventory: Inventory): Assignment {
  if (
    !row?.assignment ||
    row.assignment === changingRole ||
    row.membership_id !== inventory.membershipId ||
    row.organisation_role !== inventory.organisationRole
  )
    return { mode: 'restricted', byComputer: {} }
  return JSON.parse(row.assignment)
}

function validate(
  value: unknown,
  allowed: readonly Level[],
  computers: Set<string>
): Assignment {
  const invalid = (): never => {
    throw new HttpError(400, 'invalid computer assignment')
  }
  const level = (v: unknown): v is Level =>
    typeof v === 'string' &&
    ['guest', 'viewer', 'operator', 'admin'].includes(v) &&
    allowed.includes(v as Level)
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2)
    return invalid()
  const a = value as Record<string, unknown>
  if (a.mode === 'all' && level(a.defaultLevel))
    return { mode: 'all', defaultLevel: a.defaultLevel }
  if (
    a.mode !== 'restricted' ||
    !a.byComputer ||
    typeof a.byComputer !== 'object' ||
    Array.isArray(a.byComputer)
  )
    return invalid()
  const byComputer: Record<string, Level> = Object.create(null)
  for (const [id, v] of Object.entries(a.byComputer)) {
    if (!computers.has(id)) return invalid()
    if (v === 'none') continue
    if (!level(v)) return invalid()
    byComputer[id] = v
  }
  return { mode: 'restricted', byComputer }
}

function hidden(): never {
  throw new HttpError(404, 'not found')
}

// Construct only behind the Access rollout switch. No privileged handle or
// directory operation is exposed to the UI.
export function memberGrants(
  data: Pick<ConsoleData, 'forAccount'>,
  dir: AccountsDirectory,
  policy: GrantPolicy
) {
  async function inventory(account: string, member: string) {
    const inv = await policy.inventory(account, member)
    if (
      !inv ||
      inv.accountId !== account ||
      inv.actorId !== member ||
      !inv.membershipId.trim() ||
      !Number.isSafeInteger(inv.expiresAt) ||
      inv.expiresAt <= Date.now()
    )
      hidden()
    return inv
  }

  async function manager(identity: Identity, account: string, member: string) {
    const caller = await authorize(dir, identity, account, 'boxes.users.manage')
    const target = await dir.roleOf(account, member)
    if (!target) hidden()
    if (!mayBlock(caller, target, member === identity.uid))
      throw new HttpError(403, 'forbidden')
    return target
  }

  async function read(identity: Identity, account: string, member: string) {
    const target = await manager(identity, account, member)
    const scope = await policy.management(account, identity.uid, member)
    if (!scope) hidden()
    const inv = await inventory(account, member)
    if (target !== inv.organisationRole) hidden()
    const ids = new Set(scope.computers.map((c) => c.id))
    if (
      ids.size !== scope.computers.length ||
      ids.size !== inv.computers.length ||
      new Set(inv.computers.map((c) => c.computerId)).size !== ids.size ||
      inv.computers.some(
        (c) => c.accountId !== account || !ids.has(c.computerId)
      )
    )
      hidden()
    const db = await data.forAccount(account)
    const row = await current(db, account, member)
    if (row?.assignment === changingRole)
      throw new ConflictError('Role change in progress.')
    const revision = row?.revision ?? ''
    const assignment = effective(row, inv)
    if (assignment.mode === 'restricted') {
      assignment.byComputer = Object.fromEntries(
        Object.entries(assignment.byComputer).filter(([id]) => ids.has(id))
      )
    }
    if (inv.expiresAt <= Date.now()) hidden()
    // Bind even the initial edit to this membership and organisation role.
    const expectedRevision = JSON.stringify([
      inv.membershipId,
      target,
      revision,
    ])
    return {
      db,
      inv,
      target,
      revision,
      view: {
        computers: scope.computers,
        allowed: scope.allowed,
        assignment,
        expectedRevision,
      },
    }
  }

  return {
    // accessShadow checks live membership before calling this producer.
    async load(account: string, member: string): Promise<GrantSnapshot | null> {
      if (!(await dir.membershipsOf(member)).some((a) => a.id === account))
        return null
      const role = (await dir.members(account)).find(
        (m) => m.uid === member
      )?.role
      if (!role) return null
      const inv = await inventory(account, member)
      if (inv.organisationRole !== role) return null
      const row = await current(await data.forAccount(account), account, member)
      if (!row) return null
      return {
        ...inv,
        grantRevision: row.revision,
        assignment: effective(row, inv),
      }
    },
    async get(identity: Identity, account: string, member: string) {
      return (await read(identity, account, member)).view
    },
    // An interrupted request can strand the pending head. Only an owner
    // retry can retire it, after the directory operation has settled. The
    // original request must still match the pending revision to finish.
    async reconcileRole(identity: Identity, account: string, member: string) {
      await authorize(dir, identity, account, 'owners.manage')
      const db = await data.forAccount(account)
      const row = await current(db, account, member)
      if (row?.assignment !== changingRole) return
      if (
        !Number.isSafeInteger(row.changed_at) ||
        Date.now() - row.changed_at < 300000
      )
        throw new ConflictError(
          'Role change in progress. Check again in five minutes.'
        )
      const inv = await inventory(account, member)
      const role = await dir.roleOf(account, member)
      if (!role || role !== inv.organisationRole) hidden()
      await authorize(dir, identity, account, 'owners.manage')
      await append(
        db,
        account,
        member,
        identity,
        row.organisation_role,
        inv,
        row.revision,
        null
      )
      await policy.revoke(account, member)
    },
    async beginRoleChange(identity: Identity, account: string, member: string) {
      await authorize(dir, identity, account, 'owners.manage')
      const { db, revision, target, inv } = await read(
        identity,
        account,
        member
      )
      const pending = await append(
        db,
        account,
        member,
        identity,
        target,
        inv,
        revision,
        changingRole
      )
      // An uncertain directory outcome leaves the member locked until reconciled.
      return async () =>
        append(db, account, member, identity, target, inv, pending, null)
    },
    async save(
      identity: Identity,
      account: string,
      member: string,
      expectedRevision: string,
      value: unknown
    ) {
      const { db, view, revision, inv, target } = await read(
        identity,
        account,
        member
      )
      if (view.expectedRevision !== expectedRevision)
        throw new ConflictError('Reload the current access before saving.')
      const ids = new Set(view.computers.map((c) => c.id))

      const assignment =
        value === null ? null : validate(value, view.allowed, ids)
      if (assignment) {
        for (const c of inv.computers) {
          const level =
            assignment.mode === 'all'
              ? assignment.defaultLevel
              : assignment.byComputer[c.computerId]
          if (level && !c.verifiedLevels.includes(level))
            throw new HttpError(403, 'unsupported level')
        }
      }
      if (
        (await manager(identity, account, member)) !== target ||
        inv.expiresAt <= Date.now()
      )
        hidden()
      const next = await append(
        db,
        account,
        member,
        identity,
        target,
        inv,
        revision,
        assignment === null ? null : JSON.stringify(assignment)
      )
      // The new head already denies stale work. Do not suggest blindly
      // replaying the committed edit if a stream owner failed to acknowledge.
      try {
        await policy.revoke(account, member)
      } catch {
        return { grantRevision: next, revocationPending: true }
      }
      return { grantRevision: next, revocationPending: false }
    },
  }
}
