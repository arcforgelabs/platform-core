import { discover } from './systems'

type Snapshot = Parameters<typeof discover>[0]
type Host = Snapshot['computer'] & { accountId: string }
type Bound<T> = Host & { observedAt: number; value: T }
type Source = {
  // The transport authenticates the host and reports the actual observation
  // time. It may not substitute a poll timestamp or route by display name.
  list(host: Host, method: 'agents.list'): Promise<Bound<unknown>>
  pairings(host: Host): Promise<Bound<readonly (Host & { nodeId: string })[]>>
  now(): number
}
function same(a: Host, b: Host) {
  return (
    a.accountId === b.accountId &&
    a.computerId === b.computerId &&
    a.gatewayId === b.gatewayId &&
    a.generation === b.generation
  )
}
function fresh(host: Host, e: Bound<unknown>, now: number) {
  return (
    same(host, e) &&
    Number.isSafeInteger(e.observedAt) &&
    e.observedAt >= 0 &&
    e.observedAt <= now &&
    now - e.observedAt < 180000
  )
}
function id(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}
function upstreamIds(value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    !('agents' in value) ||
    !Array.isArray(value.agents)
  )
    return null
  const ids: string[] = []
  for (const entry of value.agents) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('id' in entry) ||
      !id(entry.id)
    )
      return null
    ids.push(entry.id)
  }
  return ids
}

// Private read-only reconciliation. The caller supplies the current,
// account-scoped registry snapshot. Only inventory and runtime may feed
// the authorised catalog. Review data must never go to a customer.
export async function readDiscovery(snapshot: Snapshot, source: Source) {
  const { computer, accountId } = snapshot
  if (
    !id(accountId) ||
    !id(computer.computerId) ||
    !id(computer.gatewayId) ||
    !Number.isSafeInteger(computer.generation) ||
    computer.generation <= 0 ||
    snapshot.version !== 1 ||
    !id(snapshot.inventoryRevision)
  )
    throw new Error('invalid')
  const host = Object.freeze({ ...computer, accountId })
  const [report, pairings] = await Promise.all([
    source.list(host, 'agents.list'),
    source.pairings(host),
  ])
  const now = source.now()
  if (!Number.isSafeInteger(now) || !fresh(host, report, now)) return null
  const ids = upstreamIds(report.value)
  if (!ids) return null
  const runtime = { ...host, observedAt: report.observedAt, ids }
  const joined = discover(snapshot, runtime)
  if (!joined) return null
  // A paired node must be in both the registry and fresh pairing evidence.
  // Duplicates cannot become usable by choosing the first row.
  const paired = new Set<string>()
  const ambiguous = new Set<string>()
  if (fresh(host, pairings, now)) {
    for (const node of pairings.value) {
      if (!same(host, node) || !id(node.nodeId)) continue
      if (paired.has(node.nodeId)) ambiguous.add(node.nodeId)
      paired.add(node.nodeId)
    }
  }
  const pairedNodeIds = (snapshot.pairedNodeIds ?? []).filter(
    (n) => paired.has(n) && !ambiguous.has(n)
  )
  const inventory = {
    version: snapshot.version,
    accountId,
    computer,
    inventoryRevision: snapshot.inventoryRevision,
    agents: joined.agents,
    pairedNodeIds,
    observedAt: report.observedAt,
  }
  const matched = new Set(joined.agents.map((a) => a.upstreamAgentId))
  const unresolved = ids.filter((i) => !matched.has(i))
  const review = {
    unresolvedUpstreamIds: unresolved,
    unmatchedClaims: snapshot.agents.length - joined.agents.length,
    // A single unclaimed resident can be proposed for an explicit backfill.
    // Only a registry write under review may assign the stable console ID.
    legacyCandidate:
      snapshot.agents.length === 0 && ids.length === 1 ? ids[0] : null,
  }
  return { inventory, runtime, review }
}
