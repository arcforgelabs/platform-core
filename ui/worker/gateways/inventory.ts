// Console V0 revision 1 (dd722eae). The shared types live on the planning
// branch. Only consume the fields needed for discovery and agent selection.
type Host = {
  computerId: string
  gatewayId: string
  generation: number
}

type Agent = Host & { agentId: string; upstreamAgentId: string }
type Target = Agent & { scope: 'agent' }
type Context = { version: 1; accountId: string }
type Inventory = Context & {
  pairedNodeIds?: readonly string[]
  inventoryRevision: string
  computer: Host
  agents: readonly Agent[]
}

type Access = Context &
  Host & {
    actorId: string
    grantRevision: string
    capabilities: readonly string[]
    expiresAt: number
  }

// Server inputs only. After verifying membership, supply the current Access
// decisions and read-only discovery snapshots for this request. Never cache
// the result across requests or use a previous list as authority for Open.
type Read = {
  enabled?: boolean
  accountId: string
  actorId: string
  now: number
  grants: readonly Access[]
  inventory: readonly Inventory[]
}

function id(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function validHost(host: Host) {
  return (
    id(host.computerId) &&
    id(host.gatewayId) &&
    Number.isSafeInteger(host.generation) &&
    host.generation > 0
  )
}

function sameHost(a: Host, b: Host) {
  return (
    a.computerId === b.computerId &&
    a.gatewayId === b.gatewayId &&
    a.generation === b.generation
  )
}

function validAgent(agent: Agent) {
  return validHost(agent) && id(agent.agentId) && id(agent.upstreamAgentId)
}

// A second claim to the same identity makes both claims unusable. Never
// break ties by array order, labels or a gateway's default agent.
function uniqueBy<T>(rows: readonly T[], key: (row: T) => string) {
  const index = new Map<string, T | null>()
  for (const row of rows) {
    const value = key(row)
    index.set(value, index.has(value) ? null : row)
  }
  return index
}

export function resolvedAgents(row: Inventory) {
  const { computerId, gatewayId, generation } = row.computer
  const agents: Agent[] = []
  const claims = row.agents.filter((agent) => sameHost(agent, row.computer))
  const byAgent = uniqueBy(claims, (agent) => agent.agentId)
  const byUpstream = uniqueBy(claims, (agent) => agent.upstreamAgentId)
  for (const agent of byUpstream.values()) {
    if (!agent || !validAgent(agent) || !byAgent.get(agent.agentId)) continue
    agents.push({
      computerId,
      gatewayId,
      generation,
      agentId: agent.agentId,
      upstreamAgentId: agent.upstreamAgentId,
    })
  }
  return agents
}

export function visibleHosts(read: Read) {
  const hosts = new Map<
    string,
    { grant: Access; agents: Agent[]; nodes: string[] }
  >()
  if (
    read.enabled !== true ||
    !id(read.accountId) ||
    !id(read.actorId) ||
    !Number.isSafeInteger(read.now)
  )
    return hosts

  const grants = uniqueBy(
    read.grants.filter(
      (g) =>
        g.version === 1 &&
        g.accountId === read.accountId &&
        g.actorId === read.actorId
    ),
    (g) => g.computerId
  )
  const current = read.inventory.filter((row) => {
    if (row.version !== 1 || row.accountId !== read.accountId) return false
    const grant = grants.get(row.computer.computerId)
    return grant && sameHost(grant, row.computer)
  })
  for (const row of uniqueBy(current, (r) => r.computer.computerId).values()) {
    if (!row || !id(row.inventoryRevision)) continue
    const grant = grants.get(row.computer.computerId)
    if (
      !grant ||
      !validHost(grant) ||
      !id(grant.grantRevision) ||
      !Number.isSafeInteger(grant.expiresAt) ||
      read.now >= grant.expiresAt ||
      !Array.isArray(grant.capabilities) ||
      !grant.capabilities.includes('discover')
    )
      continue
    hosts.set(grant.computerId, {
      grant,
      agents: resolvedAgents(row),
      nodes: Array.from(
        uniqueBy(row.pairedNodeIds ?? [], (n) => n).values()
      ).filter(id),
    })
  }
  return hosts
}

export function visibleAgents(read: Read): Agent[] {
  return Array.from(visibleHosts(read).values()).flatMap((host) => host.agents)
}

type Resolution =
  | { target: Target }
  | { code: 'invalid' | 'not_found' | 'conflict' | 'denied' | 'unavailable' }

// Select an identity only. This does not issue a session, URL or ticket.
export function resolveAgentOpen(read: Read, selector: Target): Resolution {
  if (read.enabled !== true) return { code: 'unavailable' }
  if (selector?.scope !== 'agent' || !validAgent(selector))
    return { code: 'invalid' }
  const host = visibleHosts(read).get(selector.computerId)
  if (!host || selector.gatewayId !== host.grant.gatewayId)
    return { code: 'not_found' }
  if (selector.generation !== host.grant.generation) return { code: 'conflict' }
  const agent = host.agents.find(
    (a) => a.upstreamAgentId === selector.upstreamAgentId
  )
  if (!agent || agent.agentId !== selector.agentId) return { code: 'not_found' }
  if (!host.grant.capabilities.includes('agent.open')) return { code: 'denied' }
  return { target: { scope: 'agent', ...agent } }
}
