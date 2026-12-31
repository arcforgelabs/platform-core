import type { PublicationStore } from './publication'

type Operation = Parameters<PublicationStore['lookup']>[0]

function key({ change: c }: Operation): Key {
  return [c.accountId, c.actorId, c.operationId]
}

type Stage =
  'queued' | 'claimed' | 'dispatched' | 'applied' | 'cancelled' | 'superseded'
type Key = readonly [accountId: string, actorId: string, operationId: string]
// Access provides atomic scoped operations once both schemas are installed.
export type OperationStorage = {
  read(
    key: Key
  ): Promise<{ payload: string; stage: string; receipt: string | null } | null>
  reserve(
    key: Key,
    target: Operation['change']['target'],
    payload: string
  ): Promise<boolean>
  compareAndSet(
    key: Key,
    payload: string,
    prior: Stage,
    next: Stage,
    receipt?: string
  ): Promise<boolean>
}
function canonical({ change: c, name, picture }: Operation) {
  const t = c.target
  return JSON.stringify([
    picture ? 'agent.picture' : 'agent.name',
    t.computerId,
    t.gatewayId,
    t.generation,
    t.agentId,
    t.upstreamAgentId,
    c.expectedRevision,
    c.grantRevision,
    c.healthRevision,
    c.expiresAt,
    name,
    ...(picture ? [picture] : []),
  ])
}

// Access integrates the paired schema and row policies before this is wired.
// Only call with the current account-scoped database after authorization.
export function publicationStore(db: OperationStorage): PublicationStore {
  const lookup = async (op: Operation, missing: 'conflict' | null = null) => {
    const row = await db.read(key(op))
    if (!row) return missing
    if (
      row.stage === 'cancelled' ||
      row.stage === 'superseded' ||
      row.payload !== canonical(op)
    )
      return 'conflict' as const
    return row.receipt
      ? (JSON.parse(row.receipt) as Exclude<
          Awaited<ReturnType<PublicationStore['lookup']>>,
          string | null
        >)
      : null
  }
  return {
    lookup,
    async transition(op, stage) {
      const changed =
        stage === 'enqueue'
          ? await db.reserve(key(op), op.change.target, canonical(op))
          : await db.compareAndSet(
              key(op),
              canonical(op),
              stage === 'claim' ? 'queued' : 'claimed',
              stage === 'claim' ? 'claimed' : 'dispatched'
            )
      if (changed) return 'accepted'
      return (await lookup(op, 'conflict')) ?? 'pending'
    },
    async confirm(op, result) {
      if (
        await db.compareAndSet(
          key(op),
          canonical(op),
          'dispatched',
          'applied',
          JSON.stringify(result)
        )
      )
        return result
      const existing = await lookup(op)
      if (!existing || existing === 'conflict')
        throw new Error('Unconfirmed Customize operation')
      return existing
    },
  }
}

// Service-side reconciliation only. The transport verifies the terminal
// result against this exact operation and obtains a fresh, authenticated
// profile before supplying evidence. Never free an uncertain dispatch on
// timeout alone. This function cannot dispatch or return a customer receipt.
export async function reconcileExpired(
  db: OperationStorage,
  op: Operation,
  now: number,
  evidence?: {
    accountId: string
    actorId: string
    operationId: string
    target: Operation['change']['target']
    outcome: { status: 'not_applied' } | { status: 'applied'; revision: string }
    completedAt: number
    observedAt: number
    revision: string
    name: string
    picture?: string
  }
) {
  const c = op.change
  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(c.expiresAt) ||
    now < c.expiresAt
  )
    return false
  for (const stage of ['queued', 'claimed'] as const)
    if (await db.compareAndSet(key(op), canonical(op), stage, 'cancelled'))
      return true
  if (!evidence) return false
  const { target: t, observedAt, completedAt, outcome } = evidence
  if (
    evidence.accountId !== c.accountId ||
    evidence.actorId !== c.actorId ||
    evidence.operationId !== c.operationId ||
    t.scope !== 'agent' ||
    t.computerId !== c.target.computerId ||
    t.gatewayId !== c.target.gatewayId ||
    t.generation !== c.target.generation ||
    t.agentId !== c.target.agentId ||
    t.upstreamAgentId !== c.target.upstreamAgentId ||
    !Number.isSafeInteger(completedAt) ||
    completedAt < 0 ||
    !Number.isSafeInteger(observedAt) ||
    observedAt < completedAt ||
    observedAt < c.expiresAt ||
    observedAt > now ||
    now - observedAt >= 180000 ||
    !evidence.revision
  )
    return false
  const superseded =
    outcome.status === 'applied' &&
    !!outcome.revision &&
    outcome.revision !== c.expectedRevision &&
    outcome.revision !== evidence.revision &&
    observedAt > completedAt
  if (outcome.status === 'not_applied' || superseded) {
    return db.compareAndSet(
      key(op),
      canonical(op),
      'dispatched',
      superseded ? 'superseded' : 'cancelled'
    )
  }
  if (
    outcome.status !== 'applied' ||
    outcome.revision !== evidence.revision ||
    evidence.revision === c.expectedRevision ||
    (op.picture && evidence.picture !== op.picture) ||
    evidence.name !== op.name
  )
    return false
  await publicationStore(db).confirm(op, {
    version: 1,
    accountId: c.accountId,
    operationId: c.operationId,
    target: c.target,
    appliedRevision: evidence.revision,
    verifiedAt: now,
  })
  return true
}
