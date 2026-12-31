import { decideConnectorHealth } from '../connector/health-decision'
import { verifyLocalProof } from '../local-gateway-proof'
import { checkWrite, type WriteFence } from '../signals/admission'
import {
  draftAgentName,
  readCustomize,
  type CustomizeContext,
} from './inventory'
import { identity, signedReader, type SignedSource } from './signed'

type Draft = Extract<ReturnType<typeof draftAgentName>, { ok: true }>['draft']
type Change = Omit<Draft, 'patch'> & {
  operationId: string
  healthRevision: string
  expiresAt: number
}
type Evidence = Parameters<typeof decideConnectorHealth>[0]['evidence']
type Applied = Pick<
  Change,
  'version' | 'accountId' | 'operationId' | 'target'
> & { appliedRevision: string; verifiedAt: number }
type Operation = { change: Change; name: string; picture?: string }
type State = {
  ctx: CustomizeContext
  evidence: Evidence
  signalsEnabled: boolean
  exactAgentRename: boolean
  exactAgentPicture?: boolean
}

// Persist the full canonical operation under (account,actor,operationId).
// Each transition must compare the stored operation AND the prior stage
// atomically. A lost dispatch result stays uncertain until reconciled.
export type PublicationStore = {
  lookup: (op: Operation) => Promise<'conflict' | Applied | null>
  transition: (
    op: Operation,
    stage: 'enqueue' | 'claim' | 'dispatch'
  ) => Promise<'accepted' | 'pending' | 'conflict' | Applied>
  confirm: (op: Operation, result: Applied) => Promise<Applied>
}

function authorize(state: State, op: Operation) {
  const { ctx, evidence } = state
  const { change: c } = op
  const view = readCustomize(ctx, c.target)
  if (!view.ok) return view.code
  if (
    !ctx.access ||
    ctx.actorId !== c.actorId ||
    ctx.accountId !== c.accountId ||
    c.version !== 1
  )
    return 'not_found'
  if (!Number.isSafeInteger(c.expiresAt) || c.expiresAt <= ctx.now)
    return 'expired'
  if (
    (op.picture !== undefined
      ? !state.exactAgentPicture || !/^[a-f0-9]{64}$/.test(op.picture)
      : !state.exactAgentRename) ||
    !ctx.access.capabilities.includes('agent.edit') ||
    !c.grantRevision ||
    ctx.access.grantRevision !== c.grantRevision
  )
    return 'denied'
  // This is an early read/replay lock. Only checkWrite may compare the
  // composite revision inside the transaction. A fresh read-back can have
  // newer health evidence than the operation it confirms.
  const decision = decideConnectorHealth({
    version: 1,
    accountId: ctx.accountId,
    enabled: state.signalsEnabled,
    now: ctx.now,
    target: view.target,
    access: ctx.access,
    evidence,
  })
  if (
    !decision.allowedActions.includes('agent.edit') ||
    !c.healthRevision ||
    c.expiresAt > decision.expiresAt
  )
    return 'denied'
  return null
}

// The transaction owner must hold the same snapshot and locks through
// commit, reject expired deadlines at commit and discard all writes on error.
// An external connector must also fence the actual compare-and-set on box.
export type RenameTransaction = {
  run<T>(
    execute: (scope: {
      store: PublicationStore
      fence: WriteFence
      limit: (expiresAt: number) => void
    }) => Promise<T>
  ): Promise<T>
}

// Internal only. approved must come from the server's immutable, explicitly
// confirmed preview. The connector independently checks at execution.
export async function advanceRename(
  state: State,
  approved: Draft,
  op: Operation,
  stage: 'enqueue' | 'claim' | 'dispatch',
  transaction: RenameTransaction | null
) {
  if (!transaction) return { ok: false, code: 'unavailable' } as const
  return transaction.run(async ({ store, fence, limit }) => {
    const error = authorize(state, op)
    if (error) return { ok: false, code: error } as const
    const { change: c, name } = op
    const { ctx } = state
    const t = approved.target
    if (
      !c.operationId ||
      approved.version !== 1 ||
      approved.accountId !== c.accountId ||
      approved.actorId !== c.actorId ||
      approved.expectedRevision !== c.expectedRevision ||
      approved.grantRevision !== c.grantRevision ||
      t.scope !== c.target.scope ||
      t.computerId !== c.target.computerId ||
      t.gatewayId !== c.target.gatewayId ||
      t.generation !== c.target.generation ||
      t.agentId !== c.target.agentId ||
      t.upstreamAgentId !== c.target.upstreamAgentId ||
      approved.patch['agent.picture'] !== op.picture ||
      approved.patch['agent.name'] !== name
    )
      return { ok: false, code: 'conflict' } as const
    const replay = await store.lookup(op)
    if (replay === 'conflict') return { ok: false, code: 'conflict' } as const
    if (replay) return { ok: true, status: 'applied', result: replay } as const
    const draft = draftAgentName(ctx, { ...c, name, picture: op.picture })
    if (!draft.ok) return draft
    const admission = await checkWrite(
      fence,
      stage === 'dispatch' ? 'apply' : stage,
      c
    )
    if (!admission.ok) return admission
    if (c.expiresAt > admission.expiresAt)
      return { ok: false, code: 'expired' } as const
    limit(admission.expiresAt)
    const result = await store.transition(op, stage)
    if (result === 'conflict') return { ok: false, code: 'conflict' } as const
    if (typeof result === 'object')
      return { ok: true, status: 'applied', result } as const
    if (result !== 'accepted' || stage !== 'dispatch')
      return { ok: true, status: 'pending' } as const
    // Allowlist the exact command. Never forward arbitrary fields from
    // a selector, approval or connector request to the runtime.
    return {
      ok: true,
      status: 'dispatch',
      command: {
        version: 1,
        action: op.picture ? 'agent.picture' : 'agent.name',
        ...(op.picture ? { picture: op.picture } : {}),
        target: draft.draft.target,
        accountId: c.accountId,
        actorId: c.actorId,
        operationId: c.operationId,
        grantRevision: c.grantRevision,
        healthRevision: c.healthRevision,
        expectedRevision: c.expectedRevision,
        expiresAt: c.expiresAt,
        name,
      },
    } as const
  })
}

// A connector acknowledgement alone is never Applied. The receipt and a
// later verified profile must agree on operation, target, revision and name.
export async function confirmRename(
  resolve: () => Promise<State>,
  op: Operation,
  receipt: {
    operationId: string
    revision: string
    completedAt: number
    signature: string
  },
  store: PublicationStore,
  source: SignedSource
) {
  const pending = { ok: true, status: 'pending' } as const
  const { change: c, name } = op
  const initial = await resolve()
  const error = authorize(initial, op)
  if (error) return { ok: false, code: error } as const
  const { operationId, revision, completedAt, signature } = receipt
  if (
    !operationId ||
    operationId !== c.operationId ||
    typeof revision !== 'string' ||
    !revision.trim() ||
    revision.length > 256 ||
    revision === c.expectedRevision ||
    typeof signature !== 'string' ||
    signature.length !== 86 ||
    !Number.isSafeInteger(completedAt) ||
    completedAt < 0 ||
    completedAt > initial.ctx.now ||
    completedAt >= c.expiresAt
  )
    return pending
  const request = {
    version: 1 as const,
    accountId: c.accountId,
    target: c.target,
  }
  const key = await source.key(request)
  if (
    !key ||
    !(await verifyLocalProof(key, signature, [
      'customize.applied.v1',
      op.picture ? 'agent.picture' : 'agent.name',
      ...identity(request),
      c.actorId,
      operationId,
      c.grantRevision,
      c.healthRevision,
      c.expectedRevision,
      c.expiresAt,
      name,
      ...(op.picture ? [op.picture] : []),
      revision,
      completedAt,
    ]))
  )
    return pending
  // The receipt cannot supply the read-back. Require a new challenge after
  // signature verification, then refresh authority before saving a result.
  const profile = await signedReader(source).profile?.(request)
  if (
    !profile ||
    profile.revision !== revision ||
    profile.observedAt < completedAt ||
    (op.picture && profile.data.picture !== op.picture) ||
    profile.data.name !== name
  )
    return pending
  const current = await resolve()
  const denied = authorize(current, op)
  if (denied) return { ok: false, code: denied } as const
  const ctx = current.ctx
  const view = readCustomize({ ...ctx, reports: { profile } }, c.target)
  if (
    !view.ok ||
    !view.profile ||
    view.profile.stale ||
    (await source.key(request)) !== key
  )
    return pending
  const result = await store.confirm(op, {
    version: 1,
    accountId: c.accountId,
    operationId: c.operationId,
    target: view.target,
    appliedRevision: revision,
    verifiedAt: ctx.now,
  })
  return { ok: true, status: 'applied', result } as const
}
