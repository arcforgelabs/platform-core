import { resolvedAgents, visibleHosts, resolveAgentOpen } from './inventory'
import { resourceHistory, type Measurement } from './resource-history'

type Read = Parameters<typeof visibleHosts>[0]
type Agent = Parameters<typeof resolveAgentOpen>[1]
type Host = Pick<Agent, 'computerId' | 'gatewayId' | 'generation'>
type Machine = Host & { nodeId: string | null }
type Sample = Machine & Measurement & { accountId: string }
type Backup = Host & {
  accountId: string
  retentionDays: number
  lastSuccess: number | null
  verified: boolean
}
function matches(a: Host, b: Host) {
  return (
    a.computerId === b.computerId &&
    a.gatewayId === b.gatewayId &&
    a.generation === b.generation
  )
}
function measured(n: number | null) {
  return n !== null && Number.isFinite(n) && n >= 0 ? n : null
}
// Input rows must come from Access-scoped reads. Nodes require an exact
// pairing and a separate action decision even when sharing a host grant.
export function systems(
  read: Discovery,
  samples: Sample[],
  backups: Backup[],
  permits: (target: Machine, action: string) => boolean,
  search = ''
) {
  const result = []
  for (const { grant, agents, nodes } of visibleHosts(
    reconciled(read)
  ).values()) {
    const { computerId, gatewayId, generation } = grant
    if (
      !permits({ computerId, gatewayId, generation, nodeId: null }, 'discover')
    )
      continue
    for (const nodeId of [null, ...nodes]) {
      const target = { computerId, gatewayId, generation, nodeId }
      if (!permits(target, 'discover')) continue
      const name = nodeId ?? computerId
      if (!name.toLowerCase().includes(search.toLowerCase())) continue
      const can = (action: string) =>
        grant.capabilities.includes(action) && permits(target, action)
      const evidence = can('telemetry')
        ? samples.filter(
            (s) =>
              s.accountId === read.accountId &&
              matches(s, target) &&
              s.nodeId === nodeId
          )
        : []
      const history = resourceHistory(evidence, read.now, nodeId !== null)
      const jobs =
        nodeId === null && permits(target, 'backups.read')
          ? backups.filter(
              (b) =>
                b.accountId === read.accountId &&
                matches(b, target) &&
                b.verified
            )
          : []
      const backup = jobs.length === 1 ? jobs[0] : null
      const view = can('desktop.view')
      result.push({
        target,
        agents: nodeId === null ? agents : [],
        metrics: history?.at(-1) ?? null,
        history,
        backup: backup
          ? {
              retentionDays: measured(backup.retentionDays),
              lastSuccess: measured(backup.lastSuccess),
            }
          : null,
        desktop: view
          ? { control: can('desktop.control'), audio: can('desktop.audio') }
          : null,
      })
    }
  }
  return result
}

// Called for both Open and Copy. Resolve only a verified server origin whose
// stock client supports exact agent links. Never accept a client URL.
export function agentLink(
  read: Discovery,
  selector: Agent,
  verifiedOrigin: (target: Agent) => string | null
) {
  const result = resolveAgentOpen(reconciled(read), selector)
  if ('code' in result) return result
  const origin = verifiedOrigin(result.target)
  if (!origin) return { code: 'unavailable' } as const
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return { code: 'unavailable' } as const
  }
  if (url.protocol !== 'https:' || url.origin !== origin)
    return { code: 'unavailable' } as const
  url.pathname = '/new'
  url.searchParams.set('agent', result.target.upstreamAgentId)
  return { href: url.href }
}

// Reconcile agents.list against stable claims. Treat missing mappings and
// duplicate runtime IDs as unresolved, including on legacy single-box hosts.
export function discover(
  snapshot: Read['inventory'][number],
  runtime: Host & { accountId: string; ids: readonly string[] }
) {
  if (
    runtime.accountId !== snapshot.accountId ||
    !matches(runtime, snapshot.computer)
  )
    return null
  const counts = new Map<string, number>()
  for (const id of runtime.ids) counts.set(id, (counts.get(id) ?? 0) + 1)
  const agents = resolvedAgents(snapshot).filter(
    (a) => matches(a, runtime) && counts.get(a.upstreamAgentId) === 1
  )
  return { ...snapshot, agents }
}

type Discovery = Read & {
  runtime: readonly (Parameters<typeof discover>[1] & { observedAt: number })[]
}
function reconciled(read: Discovery): Read {
  const inventory = read.inventory.map((row) => {
    const reports = read.runtime.filter(
      (r) =>
        r.accountId === row.accountId &&
        matches(r, row.computer) &&
        Number.isSafeInteger(r.observedAt) &&
        r.observedAt <= read.now &&
        read.now - r.observedAt < 180000
    )
    const evidence = reports.length === 1 ? discover(row, reports[0]) : null
    return evidence ?? { ...row, agents: [] }
  })
  return { ...read, inventory }
}
