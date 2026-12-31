// Console V0 revision 1 (#2391). Shadow only. No route, session or directory
// grant is changed by the comparison. The producer is server-side and must
// resolve the current assignment and inventory, never accept them from a tab.
import type { Identity } from '../access'
import { allowed, blockedPath, HttpError, type Role } from '../authz'
import type { ConsoleData } from '../db'
import { visibleHosts } from '../gateways/inventory'
import type { AccountsDirectory, BoxLevel } from '../keycloak'

type Level = 'none' | 'guest' | 'viewer' | 'operator' | 'admin'
export type Assignment =
  | { mode: 'all'; defaultLevel: Exclude<Level, 'none'> }
  | { mode: 'restricted'; byComputer: Record<string, Level> }

const guest = ['discover', 'agent.open'] as const
const viewer = [...guest, 'telemetry', 'desktop.view'] as const
const operator = [...viewer, 'desktop.control', 'desktop.audio'] as const
const ceiling = {
  none: [],
  guest,
  viewer,
  operator,
  admin: [...operator, 'agent.edit', 'gateway.edit'],
} as const
export type Capability = (typeof ceiling.admin)[number]

type Host = { computerId: string; gatewayId: string; generation: number }
export type Access = Host & {
  version: 1
  accountId: string
  actorId: string
  organisationRole: Role
  grantRevision: string
  expiresAt: number
  capabilities: Capability[]
}

// Trusted evidence for one actor. Policy covers the whole computer, including
// siblings. Each level needs explicit verification against native support.
type Computer = Host & {
  accountId: string
  verifiedLevels: readonly Level[]
  policy: readonly Capability[]
  runtime: readonly Capability[]
}
export type GrantSnapshot = {
  actorId: string
  accountId: string
  grantRevision: string
  expiresAt: number
  assignment: Assignment
  computers: readonly Computer[]
}

function levelFor(assignment: Assignment, id: string): Level {
  const level =
    assignment.mode === 'all'
      ? assignment.defaultLevel
      : assignment.mode === 'restricted' &&
          Object.hasOwn(assignment.byComputer, id)
        ? assignment.byComputer[id]
        : 'none'
  return typeof level === 'string' && Object.hasOwn(ceiling, level)
    ? level
    : 'none'
}

function capabilities(
  level: Level,
  baseline: Level,
  computer: Computer
): Capability[] {
  if (!computer.verifiedLevels.includes(level)) return []
  const prior: readonly Capability[] = ceiling[baseline]
  const permitted = ceiling[level].filter(
    (c) =>
      prior.includes(c) &&
      computer.policy.includes(c) &&
      computer.runtime.includes(c)
  )
  if (!permitted.includes('discover')) return []
  return permitted.filter(
    (c) =>
      (c !== 'desktop.control' && c !== 'desktop.audio') ||
      permitted.includes('desktop.view')
  )
}

type Directory = Pick<
  AccountsDirectory,
  | 'membershipsOf'
  | 'members'
  | 'boxUsers'
  | 'memberGroupPaths'
  | 'verifiedMemberInAnyGroup'
>
type Source = {
  enabled?: boolean
  directory: Directory
  load(accountId: string, actorId: string): Promise<GrantSnapshot | null>
}

function hidden(): never {
  throw new HttpError(404, 'not found')
}

// roleOf can repair owner membership. These directory reads never do.
// boxUsers already applies inherited customer rights, explicit staff grants
// and blocks. A legacy level is a comparison label only, never runtime proof.
async function compare(source: Source, identity: Identity, accountId: string) {
  const actorId = identity.uid
  const dir = source.directory
  if (
    source.enabled !== true ||
    !actorId ||
    !(await dir.membershipsOf(actorId)).some((a) => a.id === accountId)
  )
    hidden()
  const role = (await dir.members(accountId)).find(
    (m) => m.uid === actorId
  )?.role
  if (!role || !allowed(role, 'boxes.read')) hidden()

  const snapshot = await source.load(accountId, actorId)
  if (
    !snapshot ||
    snapshot.accountId !== accountId ||
    snapshot.actorId !== actorId ||
    !snapshot.grantRevision.trim() ||
    !Number.isSafeInteger(snapshot.expiresAt) ||
    snapshot.expiresAt <= Date.now()
  )
    hidden()
  const { grantRevision, expiresAt, assignment } = snapshot
  const hosts = snapshot.computers.filter((c) => c.accountId === accountId)
  if (
    new Set(hosts.map((c) => c.computerId)).size !== hosts.length ||
    new Set(hosts.map((c) => c.gatewayId)).size !== hosts.length
  )
    hidden()

  const levels = new Map<string, BoxLevel>()
  for (const computer of hosts) {
    const { computerId, gatewayId, generation } = computer
    if (
      !computerId.trim() ||
      !gatewayId.trim() ||
      !Number.isSafeInteger(generation) ||
      generation <= 0
    )
      hidden()
    const users = (await dir.boxUsers(accountId, computerId)).filter(
      (u) => u.uid === actorId
    )
    if (users.length === 1) levels.set(computerId, users[0].level)
  }

  // Inherited entries require enabled and verified users in boxUsers.
  // Explicit groups bypass that check, so verify those against the live
  // member record too. A missing group reader cannot establish eligibility.
  const groups = await dir.memberGroupPaths?.(accountId, actorId)
  if (
    !groups ||
    !(await dir.membershipsOf(actorId)).some((a) => a.id === accountId)
  )
    hidden()
  const rows = []
  for (const computer of hosts) {
    const { computerId, gatewayId, generation } = computer
    const explicit = [
      `boxes/${computerId}/operate`,
      `boxes/${computerId}/administer`,
    ].filter((path) => groups.has(`/${path}`))
    if (
      explicit.length &&
      !(await dir.verifiedMemberInAnyGroup?.(accountId, actorId, explicit))
    )
      hidden()
    const legacy = groups.has(`/${blockedPath(computerId)}`)
      ? null
      : (levels.get(computerId) ?? null)
    const baseline = legacyLevel(legacy)
    const proposed = levelFor(assignment, computerId)
    const access: Access = {
      version: 1,
      actorId,
      accountId,
      organisationRole: role,
      computerId,
      gatewayId,
      generation,
      grantRevision,
      expiresAt,
      capabilities: capabilities(proposed, baseline, computer),
    }
    rows.push({ legacy, baseline, proposed, access })
  }
  if (expiresAt <= Date.now()) hidden()
  return rows
}

function legacyLevel(level: BoxLevel | null): Level {
  if (level === 'administer') return 'admin'
  if (level === 'operate') return 'operator'
  return 'none'
}

// Gateways resolves the exact agent or node. Only the host grant is shared.
// Use with freshly computed decisions, never with a client-supplied Access.
export function permits(
  access: Access,
  target: Host & { accountId: string; actorId: string },
  capability: string
) {
  return (
    access.version === 1 &&
    Number.isSafeInteger(access.expiresAt) &&
    access.expiresAt > Date.now() &&
    access.actorId === target.actorId &&
    access.accountId === target.accountId &&
    access.computerId === target.computerId &&
    access.gatewayId === target.gatewayId &&
    Number.isSafeInteger(access.generation) &&
    access.generation > 0 &&
    access.generation === target.generation &&
    access.capabilities.includes('discover') &&
    ((capability !== 'desktop.control' && capability !== 'desktop.audio') ||
      access.capabilities.includes('desktop.view')) &&
    ceiling.admin.some(
      (c) => c === capability && access.capabilities.includes(c)
    )
  )
}

function unchanged(current: Access, previous: Access, capability: string) {
  return (
    current.grantRevision === previous.grantRevision &&
    current.organisationRole === previous.organisationRole &&
    permits(current, previous, capability) &&
    permits(previous, current, capability)
  )
}

type Inventory = Parameters<typeof visibleHosts>[0]['inventory']
type AgentTarget = Host & {
  scope: 'agent'
  agentId: string
  upstreamAgentId: string
}

export function accessShadow(source: Source) {
  async function visible(identity: Identity, accountId: string) {
    const rows = await compare(source, identity, accountId)
    return rows.flatMap(({ access }) =>
      access.capabilities.includes('discover') ? [access] : []
    )
  }

  return {
    // For internal migration review only. Never serialize comparison rows.
    compare: (identity: Identity, accountId: string) =>
      compare(source, identity, accountId),
    visible,
    // Repeat at claim and apply. Earlier decisions are selectors, never proof.
    async recheck(identity: Identity, previous: Access, capability: string) {
      if (
        previous.version !== 1 ||
        previous.actorId !== identity.uid ||
        !Number.isSafeInteger(previous.expiresAt) ||
        previous.expiresAt <= Date.now()
      )
        return false
      const current = await visible(identity, previous.accountId).catch(
        (error) => {
          if (error instanceof HttpError && error.status === 404) return []
          throw error
        }
      )
      return current.some((a) => unchanged(a, previous, capability))
    },

    // Current server discovery only. Read once per check and repeat at
    // execution. Never combine a stable agent ID and a sibling's upstream ID.
    async agent(
      identity: Identity,
      accountId: string,
      target: AgentTarget,
      capability: 'discover' | 'agent.open' | 'agent.edit' | 'telemetry',
      inventory: (account: string, computer: string) => Promise<Inventory>,
      expectedRevision?: string
    ) {
      const { computerId, gatewayId, generation, agentId, upstreamAgentId } =
        target
      if (
        target.scope !== 'agent' ||
        !['discover', 'agent.open', 'agent.edit', 'telemetry'].includes(
          capability
        )
      )
        hidden()
      const grants = await visible(identity, accountId)
      const grant = grants.find((g) => g.computerId === computerId)
      if (
        !grant ||
        grant.gatewayId !== gatewayId ||
        grant.generation !== generation ||
        !grant.capabilities.includes(capability) ||
        (expectedRevision !== undefined &&
          expectedRevision !== grant.grantRevision)
      )
        hidden()
      const rows = (await inventory(accountId, computerId)).filter(
        (row) =>
          row.accountId === accountId && row.computer.computerId === computerId
      )
      if (rows.length !== 1) hidden()
      const host = visibleHosts({
        enabled: true,
        accountId,
        actorId: identity.uid,
        grants,
        inventory: rows,
        now: Date.now(),
      }).get(computerId)
      const agent = host?.agents.find(
        (a) => a.agentId === agentId && a.upstreamAgentId === upstreamAgentId
      )
      if (!agent) hidden()
      const fresh = (await visible(identity, accountId)).find(
        (g) => g.computerId === computerId
      )
      if (!fresh || !unchanged(fresh, grant, capability)) hidden()
      return {
        access: fresh,
        target: { scope: 'agent' as const, ...agent },
        inventoryRevision: rows[0].inventoryRevision,
      }
    },

    // First scoped read (#1909). Keep SQL and the account handle inside the
    // adapter. D1 has no RLS and Postgres allows account-wide appearance reads.
    async labels(
      data: Pick<ConsoleData, 'forAccount'>,
      identity: Identity,
      accountId: string
    ) {
      const grants = await visible(identity, accountId)
      if (!grants.length) return []
      const db = await data.forAccount(accountId)
      const labels: { box_id: string; label: string | null }[] = []
      // D1 permits 100 parameters, including the account.
      for (let i = 0; i < grants.length; i += 99) {
        const ids = grants.slice(i, i + 99).map((a) => a.computerId)
        const result = await db
          .prepare(
            `SELECT box_id, label FROM agent_appearance
           WHERE account_id = ? AND box_id IN (${ids.map(() => '?').join(', ')})
           ORDER BY box_id`
          )
          .bind(accountId, ...ids)
          .all<{ box_id: string; label: string | null }>()
        labels.push(...result.results)
      }
      // Discard the read if authority changed while the query was in flight.
      const current = new Map(
        (await visible(identity, accountId)).map((a) => [a.computerId, a])
      )
      for (const grant of grants) {
        const fresh = current.get(grant.computerId)
        if (!fresh || !unchanged(fresh, grant, 'discover')) hidden()
      }
      return labels
    },
  }
}
