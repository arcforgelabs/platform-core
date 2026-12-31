// Console V0 Signals, contract revision 1 (dd722eae). This adapter only
// decides connector edits. Independent desktop and recovery checks stay separate.
type Context = { version: 1; accountId: string }
type Host = { computerId: string; gatewayId: string; generation: number }
type Target = Host &
  (
    | { scope: 'gateway' }
    | { scope: 'agent'; agentId: string; upstreamAgentId: string }
  )
type EvidenceTarget = Target | (Host & { scope: 'node'; nodeId: string })
type Edit = 'agent.edit' | 'gateway.edit'
type Access = Context &
  Host & {
    capabilities: readonly string[]
    expiresAt: number
  }
type Health = Context & {
  target: EvidenceTarget
  source: 'connector' | 'probe' | 'runtime' | 'maintenance'
  sequence: number
  observedAt: number
  expiresAt: number
  state:
    | 'connected'
    | 'unknown'
    | 'stale'
    | 'offline'
    | 'updating'
    | 'missing'
    | 'disabled'
  allowedActions: readonly string[]
  reason: string
  healthRevision: string
  incidentId: string | null
}

type Input = Context & {
  enabled: boolean
  now: number
  target: Target
  access: Access
  evidence: readonly Health[]
}

function sameHost(a: Host, b: Host) {
  return (
    a.computerId === b.computerId &&
    a.gatewayId === b.gatewayId &&
    a.generation === b.generation
  )
}

function applies(scope: EvidenceTarget, target: Target) {
  return (
    sameHost(scope, target) &&
    (scope.scope === 'gateway' ||
      (scope.scope === 'agent' &&
        target.scope === 'agent' &&
        scope.agentId === target.agentId &&
        scope.upstreamAgentId === target.upstreamAgentId))
  )
}

// Input order is acceptance order. A repeated poll cannot replace the
// accepted observation, move its deadline, or clear a lock.
function latest({ accountId, target, evidence }: Input) {
  const streams = new Map<string, Health>()
  for (const sample of evidence) {
    if (
      sample.version !== 1 ||
      sample.accountId !== accountId ||
      !applies(sample.target, target)
    )
      continue
    const key = sample.target.scope + '/' + sample.source
    const prior = streams.get(key)
    if (!prior || sample.sequence > prior.sequence) streams.set(key, sample)
  }
  return [...streams.values()]
}

function classify(sample: Health, now: number) {
  const { source, observedAt, state } = sample
  // As in connection(), use the accepted sample time, never the poll time.
  const expiresAt =
    source === 'connector'
      ? Math.min(sample.expiresAt, observedAt + 180_000)
      : sample.expiresAt
  if (now >= expiresAt) {
    return source === 'connector'
      ? ({ state: 'stale', reason: 'report_expired', expiresAt } as const)
      : ({ state: 'unknown', reason: 'evidence_expired', expiresAt } as const)
  }
  // No independent inventory proof in this adapter. Never echo diagnostics.
  if (state === 'missing' || state === 'disabled' || state === 'unknown')
    return { state: 'unknown', reason: 'evidence_unknown', expiresAt } as const
  const reason = {
    connected: 'fresh_report',
    stale: 'report_expired',
    offline: 'target_offline',
    updating: 'target_updating',
  }[state]
  return { state, reason, expiresAt }
}

// Call with a server-resolved target, current verified grant and accepted
// evidence. Re-evaluate at each write boundary. This is not a reusable lease.
export function decideConnectorHealth(input: Input) {
  const { accountId, target, now, access } = input
  const context = { version: 1 as const, accountId, target }
  const unknown = (reason: string) => ({
    ...context,
    source: null,
    sequence: null,
    observedAt: null,
    healthRevision: null,
    incidentId: null,
    state: 'unknown' as const,
    reason,
    expiresAt: now,
    allowedActions: [] as Edit[],
  })
  if (input.enabled !== true) return unknown('signals_unavailable')
  if (
    input.version !== 1 ||
    access.version !== 1 ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isSafeInteger(target.generation) ||
    target.generation < 1 ||
    !accountId ||
    !target.computerId ||
    !target.gatewayId ||
    (target.scope !== 'gateway' &&
      (target.scope !== 'agent' ||
        !target.agentId ||
        !target.upstreamAgentId)) ||
    !sameHost(access, target) ||
    access.accountId !== accountId ||
    !Number.isSafeInteger(access.expiresAt) ||
    now >= access.expiresAt ||
    !access.capabilities.includes('discover')
  )
    return unknown('access_unavailable')

  const samples = latest(input)
  const decisions = []
  let expiresAt = access.expiresAt
  for (const sample of samples) {
    if (
      !Number.isSafeInteger(sample.sequence) ||
      sample.sequence < 0 ||
      !Number.isSafeInteger(sample.observedAt) ||
      sample.observedAt < 0 ||
      sample.observedAt > now ||
      !Number.isSafeInteger(sample.expiresAt) ||
      !sample.healthRevision
    )
      return unknown('invalid_evidence')
    const status = classify(sample, now)
    expiresAt = Math.min(expiresAt, status.expiresAt)
    decisions.push({ sample, ...status })
  }

  // A host incident covers every resident. A healthy host alone cannot
  // establish agent readiness. Order simultaneous faults independently of arrival.
  const priority = {
    updating: 0,
    offline: 1,
    stale: 2,
    unknown: 3,
    connected: 4,
  }
  const blockers = decisions.filter((d) => d.state !== 'connected')
  blockers.sort(
    (a, b) =>
      Number(b.sample.target.scope === 'gateway') -
        Number(a.sample.target.scope === 'gateway') ||
      priority[a.state] - priority[b.state] ||
      a.sample.source.localeCompare(b.sample.source)
  )
  const decision =
    blockers[0] ??
    decisions.find(
      ({ sample }) =>
        sample.source === 'connector' && sample.target.scope === target.scope
    )
  if (!decision) return unknown('report_missing')

  const { sample, state, reason } = decision
  const edit: Edit = target.scope === 'agent' ? 'agent.edit' : 'gateway.edit'
  const allowed =
    state === 'connected' &&
    access.capabilities.includes(edit) &&
    sample.allowedActions.includes(edit)
  return {
    ...context,
    state,
    reason,
    expiresAt,
    source: sample.source,
    sequence: sample.sequence,
    observedAt: sample.observedAt,
    healthRevision: sample.healthRevision,
    incidentId: sample.incidentId,
    allowedActions: allowed ? [edit] : [],
  }
}

// A queued operation needs a revision covering the complete decision.
// A recovered maintenance lease must invalidate earlier work even when the
// last accepted connector sample has not changed. Keep the constituent
// revisions private and the digest independent of evidence arrival order.
export async function editHealth(
  input: Input & {
    inventoryRevision: string
    maintenanceRevision: string
    maintenanceClear: boolean
    verifiedUntil: number
  }
) {
  const decision = decideConnectorHealth(input)
  if (decision.state !== 'connected') return decision
  const samples = latest(input)
  const t = input.target
  const blocked = (reason: string) => ({
    ...decision,
    reason,
    state: 'unknown' as const,
    expiresAt: input.now,
    allowedActions: [] as Edit[],
  })
  if (
    !input.inventoryRevision ||
    !input.maintenanceRevision ||
    !Number.isSafeInteger(input.verifiedUntil) ||
    input.verifiedUntil <= input.now ||
    input.maintenanceClear !== true
  )
    return blocked('verification_required')
  if (
    !samples.some(
      (s) => s.source === 'probe' && s.target.scope === 'gateway'
    ) ||
    (t.scope === 'agent' &&
      !samples.some(
        (s) => s.source === 'runtime' && s.target.scope === 'agent'
      ))
  )
    return blocked('evidence_missing')
  const streams = samples
    .map((s) =>
      JSON.stringify([
        s.target.scope,
        s.source,
        s.sequence,
        s.observedAt,
        s.healthRevision,
      ])
    )
    .sort()
  const data = JSON.stringify([
    input.accountId,
    t.computerId,
    t.gatewayId,
    t.generation,
    t.scope,
    t.scope === 'agent' ? [t.agentId, t.upstreamAgentId] : null,
    input.inventoryRevision,
    input.maintenanceRevision,
    streams,
  ])
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(data)
  )
  const healthRevision = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')
  return {
    ...decision,
    healthRevision,
    expiresAt: Math.min(decision.expiresAt, input.verifiedUntil),
  }
}
