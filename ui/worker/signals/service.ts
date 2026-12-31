import {
  editHealth,
  type decideConnectorHealth,
} from '../connector/health-decision'
import type { ConsoleDb } from '../db'
import { pollAlloy } from './alloy'
import { expireSignals } from './store'

type Input = Parameters<typeof decideConnectorHealth>[0]
type Sample = Input['evidence'][number]
type Row = {
  resource: string
  source: Sample['source']
  state: Sample['state']
  observed_ms: number
  expires_ms: number
  revision: string
  sequence: number
  occurrence: string | null
}
const select = `SELECT resource,source,state,observed_ms,expires_ms,revision,sequence,occurrence
 FROM signal_streams WHERE account_id=? AND box_id=? AND gateway_id=? AND generation=?`

// Read through the authoritative transaction when building a WriteFence.
// The row never grants an edit. Only the current verified connector adapter
// can supply actions, and only for the persisted revision and observation.
export async function currentEvidence(db: ConsoleDb, input: Input) {
  const { target, accountId, access, now } = input
  if (
    !input.enabled ||
    access.accountId !== accountId ||
    access.computerId !== target.computerId ||
    access.gatewayId !== target.gatewayId ||
    access.generation !== target.generation ||
    !access.capabilities.includes('discover') ||
    !(access.expiresAt > now)
  )
    return []
  const { results } = await db
    .prepare(select)
    .bind(accountId, target.computerId, target.gatewayId, target.generation)
    .all<Row>()
  const resource =
    target.scope === 'agent'
      ? JSON.stringify([target.agentId, target.upstreamAgentId])
      : 'gateway'
  const gateway = {
    scope: 'gateway' as const,
    computerId: target.computerId,
    gatewayId: target.gatewayId,
    generation: target.generation,
  }
  const samples: Sample[] = []
  for (const row of results) {
    if (row.resource !== 'gateway' && row.resource !== resource) continue
    const t = row.resource === 'gateway' ? gateway : target
    const report = input.evidence.find(
      (s) =>
        s.version === 1 &&
        s.source === 'connector' &&
        row.source === 'connector' &&
        s.accountId === accountId &&
        s.target.scope === t.scope &&
        s.target.computerId === t.computerId &&
        s.target.gatewayId === t.gatewayId &&
        s.target.generation === t.generation &&
        (t.scope === 'gateway' ||
          (s.target.scope === 'agent' &&
            s.target.agentId === t.agentId &&
            s.target.upstreamAgentId === t.upstreamAgentId)) &&
        s.sequence === row.sequence &&
        s.observedAt === row.observed_ms &&
        s.healthRevision === row.revision &&
        s.state === 'connected'
    )
    samples.push({
      version: 1,
      accountId,
      target: t,
      source: row.source,
      sequence: row.sequence,
      observedAt: row.observed_ms,
      expiresAt: Math.min(row.expires_ms, report?.expiresAt ?? row.expires_ms),
      state: row.state,
      reason: row.state,
      allowedActions: report?.allowedActions ?? [],
      healthRevision: row.revision,
      incidentId: row.occurrence,
    })
  }
  return samples
}

export async function availability(
  db: ConsoleDb,
  input: Parameters<typeof editHealth>[0]
) {
  return editHealth({ ...input, evidence: await currentEvidence(db, input) })
}
// Private staff handler only. The caller verifies the support grant for the
// exact generation and commits an audit entry before returning the link.
export async function investigate(
  db: ConsoleDb,
  accountId: string,
  target: Input['target'],
  occurrence: string,
  authorizeAndAudit: (entry: {
    accountId: string
    target: Input['target']
    occurrence: string
  }) => Promise<boolean>
) {
  if (!(await authorizeAndAudit({ accountId, target, occurrence }))) return null
  const { results } = await db
    .prepare(select)
    .bind(accountId, target.computerId, target.gatewayId, target.generation)
    .all<Row>()
  const resource =
    target.scope === 'gateway'
      ? 'gateway'
      : JSON.stringify([target.agentId, target.upstreamAgentId])
  const row = results.find(
    (r) => r.resource === resource && r.occurrence === occurrence
  )
  if (!row) return null
  const params = new URLSearchParams({
    'var-box': target.computerId,
    from: String(row.observed_ms - 900000),
    to: String(row.observed_ms + 900000),
  })
  return {
    dashboardPath: '/d/managed-box-health?' + params,
    source: row.source,
    observedAt: row.observed_ms,
    revision: row.revision,
    runbook: 'docs/handover/box-telemetry.md',
  }
}

// One scheduler per trusted batch. Do not cache credentials or grants.
// Coalesce simultaneous ticks and never replay a prior result as new data.
export function shadowScheduler() {
  let next = 0
  let pending: ReturnType<typeof pollAlloy> | undefined
  return async function tick(...args: Parameters<typeof pollAlloy>) {
    const [, db, , now] = args
    if (pending || now < next) return { status: 'skipped' } as const
    next = now + 55000 + Math.floor(Math.random() * 5000)
    pending = pollAlloy(...args)
    try {
      return await pending
    } finally {
      pending = undefined
      await expireSignals(db, now)
    }
  }
}
