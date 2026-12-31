import type { Delivery } from '../account/contracts'
import type { decideConnectorHealth } from '../connector/health-decision'
import type { ConsoleDb } from '../db'

type Input = Parameters<typeof decideConnectorHealth>[0]
type Sample = Input['evidence'][number]
type Host = Pick<Input['target'], 'computerId' | 'gatewayId' | 'generation'>
export type Audience = Host & {
  accountId: string
  grantRevision: string
  agents: readonly { agentId: string; upstreamAgentId: string }[]
  recipient: string
  expiresAt: number
}
const titles = {
  offline: 'Gateway or agent offline',
  updating: 'Update in progress',
  stale: 'Connection report expired',
  unknown: 'Waiting for a fresh check',
}

function scope(account: string, host: Host) {
  return [account, host.computerId, host.gatewayId, host.generation]
}
const whereHost = 'account_id=? AND box_id=? AND gateway_id=? AND generation=?'

// Scope and generation must come from the verified inventory at observation
// time. No account or resource labels from Grafana are trusted here.
const ingest = `INSERT INTO signal_streams
(account_id,box_id,gateway_id,generation,resource,source,sequence,observed_ms,expires_ms,revision,state,occurrence,opened_ms)
VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(account_id,box_id,gateway_id,generation,resource,source)
DO UPDATE SET sequence=excluded.sequence, observed_ms=excluded.observed_ms,
 expires_ms=excluded.expires_ms, revision=excluded.revision, state=excluded.state,
 occurrence=CASE WHEN signal_streams.state=excluded.state THEN signal_streams.occurrence ELSE excluded.occurrence END,
 opened_ms=CASE WHEN signal_streams.state=excluded.state THEN signal_streams.opened_ms ELSE excluded.opened_ms END
WHERE signal_streams.sequence < excluded.sequence AND signal_streams.observed_ms < excluded.observed_ms`

export async function recordSignal(db: ConsoleDb, sample: Sample, now: number) {
  const t = sample.target
  if (
    t.scope === 'node' ||
    !Number.isSafeInteger(sample.sequence) ||
    sample.sequence < 0 ||
    !Number.isSafeInteger(sample.observedAt) ||
    sample.observedAt < 0 ||
    sample.observedAt > now ||
    !Number.isSafeInteger(sample.expiresAt) ||
    sample.expiresAt <= now ||
    !sample.healthRevision
  )
    return false
  const expires =
    sample.source === 'connector'
      ? Math.min(sample.expiresAt, sample.observedAt + 180000)
      : sample.expiresAt
  if (expires <= now) return false
  const resource =
    t.scope === 'gateway'
      ? 'gateway'
      : JSON.stringify([t.agentId, t.upstreamAgentId])
  const state =
    sample.state === 'missing' || sample.state === 'disabled'
      ? 'unknown'
      : sample.state
  const active = state !== 'connected'
  const result = await db
    .prepare(ingest)
    .bind(
      ...scope(sample.accountId, t),
      resource,
      sample.source,
      sample.sequence,
      sample.observedAt,
      expires,
      sample.healthRevision,
      state,
      active ? crypto.randomUUID() : null,
      active ? now : null
    )
    .run()
  return result.meta.changes === 1
}

// Expiry is also enforced synchronously in the decision. The scheduler
// only changes what appears in the Inbox, never the grant or report age.
export async function expireSignals(db: ConsoleDb, now: number) {
  const due =
    "SELECT account_id,box_id,gateway_id,generation,resource,source,sequence FROM signal_streams WHERE expires_ms<=? AND state NOT IN ('stale','unknown') LIMIT 50"
  const rows = await db.prepare(due).bind(now).all<{
    account_id: string
    box_id: string
    gateway_id: string
    generation: number
    resource: string
    source: string
    sequence: number
  }>()
  if (!rows.results.length) return
  const expire = `UPDATE signal_streams SET state=?,occurrence=?,opened_ms=? WHERE ${whereHost} AND resource=? AND source=? AND sequence=? AND expires_ms<=? AND state NOT IN ('stale','unknown')`
  await db.batch(
    rows.results.map((r) =>
      db
        .prepare(expire)
        .bind(
          r.source === 'connector' ? 'stale' : 'unknown',
          crypto.randomUUID(),
          now,
          r.account_id,
          r.box_id,
          r.gateway_id,
          r.generation,
          r.resource,
          r.source,
          r.sequence,
          now
        )
    )
  )
}

// System service only. Supply a freshly verified computer grant per request.
// The V0 computer grant covers all its agents. Never select staff diagnostics.
const feed = `SELECT s.occurrence,s.resource,s.state,s.opened_ms,r.read_ms FROM signal_streams s
LEFT JOIN signal_receipts r ON r.account_id=s.account_id AND r.box_id=s.box_id AND r.occurrence=s.occurrence AND r.recipient=?
WHERE s.account_id=? AND s.box_id=? AND s.gateway_id=? AND s.generation=?
AND s.occurrence IS NOT NULL AND (r.dismissed_ms IS NULL OR ?=1)
AND NOT EXISTS (
  SELECT 1 FROM signal_streams parent
  WHERE parent.account_id=s.account_id AND parent.box_id=s.box_id
    AND parent.gateway_id=s.gateway_id AND parent.generation=s.generation
    AND parent.resource='gateway' AND parent.source='probe' AND parent.state='offline'
    AND (s.resource<>'gateway' OR s.source<>'probe')
) ORDER BY s.opened_ms DESC,s.occurrence`
async function active(
  db: ConsoleDb,
  grant: Audience,
  now: number,
  includeDismissed: boolean
) {
  if (!(grant.expiresAt > now) || !grant.recipient) return []
  const rows = await db
    .prepare(feed)
    .bind(
      grant.recipient,
      ...scope(grant.accountId, grant),
      includeDismissed ? 1 : 0
    )
    .all<{
      occurrence: string
      resource: string
      state: keyof typeof titles
      opened_ms: number
      read_ms: number | null
    }>()
  const visible = new Set(
    grant.agents.map((a) => JSON.stringify([a.agentId, a.upstreamAgentId]))
  )
  return rows.results.filter(
    (r) => r.resource === 'gateway' || visible.has(r.resource)
  )
}

export async function inbox(db: ConsoleDb, grant: Audience, now: number) {
  return (await active(db, grant, now, false)).map((r) => ({
    occurrence: r.occurrence,
    title: titles[r.state],
    at: r.opened_ms,
    read: r.read_ms !== null,
    computerId: grant.computerId,
    gatewayId: grant.gatewayId,
    generation: grant.generation,
    agentId:
      r.resource === 'gateway' ? null : (JSON.parse(r.resource)[0] as string),
  }))
}

const mark = `INSERT INTO signal_receipts(account_id,box_id,occurrence,recipient,read_ms,dismissed_ms)
SELECT account_id,box_id,occurrence,?,?,? FROM signal_streams WHERE ${whereHost} AND occurrence=? AND resource=?
ON CONFLICT(account_id,box_id,occurrence,recipient) DO UPDATE SET dismissed_ms=COALESCE(signal_receipts.dismissed_ms,excluded.dismissed_ms)`
export async function receipt(
  db: ConsoleDb,
  grant: Audience,
  occurrence: string,
  action: 'read' | 'dismiss',
  now: number
) {
  if (!(grant.expiresAt > now) || !grant.recipient) return false
  const lookup = `SELECT resource FROM signal_streams WHERE ${whereHost} AND occurrence=?`
  const row = await db
    .prepare(lookup)
    .bind(...scope(grant.accountId, grant), occurrence)
    .first<{ resource: string }>()
  if (
    !row ||
    (row.resource !== 'gateway' &&
      !grant.agents.some(
        (a) => JSON.stringify([a.agentId, a.upstreamAgentId]) === row.resource
      ))
  )
    return false
  return (
    (
      await db
        .prepare(mark)
        .bind(
          grant.recipient,
          now,
          action === 'dismiss' ? now : null,
          ...scope(grant.accountId, grant),
          occurrence,
          row.resource
        )
        .run()
    ).meta.changes === 1
  )
}

// Account owns preferences, deduplication and delivery. Re-read the current
// audience at send time. Dismissals affect the Inbox only.
type IncidentEvent = Pick<
  Delivery,
  | 'version'
  | 'accountId'
  | 'recipientId'
  | 'eventId'
  | 'incidentId'
  | 'target'
  | 'category'
>
export async function incidentEvents(
  db: ConsoleDb,
  grant: Audience,
  now: number
): Promise<IncidentEvent[]> {
  const rows = await active(db, grant, now, true)
  const { accountId, recipient, computerId, gatewayId, generation } = grant
  const host = { computerId, gatewayId, generation }
  return rows.map((row) => {
    const [agentId, upstreamAgentId] =
      row.resource === 'gateway' ? [] : JSON.parse(row.resource)
    return {
      version: 1,
      accountId,
      recipientId: recipient,
      category: 'incident',
      eventId: row.occurrence,
      incidentId: row.occurrence,
      target:
        row.resource === 'gateway'
          ? { ...host, scope: 'gateway' }
          : { ...host, scope: 'agent', agentId, upstreamAgentId },
    }
  })
}
