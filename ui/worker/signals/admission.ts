import { editHealth } from '../connector/health-decision'

type Input = Parameters<typeof editHealth>[0]
type Change = Pick<Input, 'version' | 'accountId' | 'target'> & {
  actorId: string
  operationId: string
  grantRevision: string
  healthRevision: string
  expectedRevision: string
  expiresAt: number
}
type Snapshot = Input & {
  access: Input['access'] & { actorId: string; grantRevision: string }
  revision: string
}
type Stage = 'enqueue' | 'claim' | 'apply'

// The action owner must read and perform the operation inside the same
// authoritative transaction, respecting the returned deadline. A split
// store without an atomic fence cannot supply this interface.
type Verdict =
  | { ok: true; expiresAt: number }
  | {
      ok: false
      code:
        | 'unavailable'
        | 'not_found'
        | 'conflict'
        | 'expired'
        | 'denied'
        | 'TARGET_READ_ONLY'
      reason?: string
    }
export type WriteFence = {
  transaction(
    stage: Stage,
    change: Change,
    check: (current: Snapshot | null) => Promise<Verdict>
  ): Promise<Verdict>
}

// The fence owner calls this before its guarded mutation at each stage.
// A previous stage's result is never an input.
export async function checkWrite(
  fence: WriteFence | null,
  stage: Stage,
  change: Change
) {
  const deny = (
    code:
      | 'unavailable'
      | 'not_found'
      | 'expired'
      | 'conflict'
      | 'denied'
      | 'TARGET_READ_ONLY'
  ) => ({ ok: false as const, code })
  if (!fence) return deny('unavailable')
  try {
    return await fence.transaction(stage, change, async (current) => {
      if (
        !current ||
        current.accountId !== change.accountId ||
        current.access.actorId !== change.actorId
      )
        return deny('not_found')
      const { target: t, access, now } = current
      const c = change.target
      if (
        change.version !== 1 ||
        !change.operationId ||
        !change.actorId ||
        !change.grantRevision ||
        !change.expectedRevision
      )
        return deny('denied')
      if (
        t.computerId !== c.computerId ||
        t.gatewayId !== c.gatewayId ||
        t.scope !== c.scope ||
        (t.scope === 'agent' &&
          (c.scope !== 'agent' ||
            t.agentId !== c.agentId ||
            t.upstreamAgentId !== c.upstreamAgentId))
      )
        return deny('not_found')
      if (
        t.generation !== c.generation ||
        current.revision !== change.expectedRevision ||
        access.grantRevision !== change.grantRevision
      )
        return deny('conflict')
      if (
        !Number.isSafeInteger(change.expiresAt) ||
        !Number.isSafeInteger(current.verifiedUntil) ||
        now >=
          Math.min(change.expiresAt, current.verifiedUntil, access.expiresAt)
      )
        return deny('expired')
      const edit = t.scope === 'agent' ? 'agent.edit' : 'gateway.edit'
      if (!access.capabilities.includes(edit)) return deny('denied')
      const health = await editHealth(current)
      if (!health.allowedActions.includes(edit))
        return { ...deny('TARGET_READ_ONLY'), reason: health.reason }
      if (health.healthRevision !== change.healthRevision)
        return deny('conflict')
      return {
        ok: true as const,
        expiresAt: Math.min(
          change.expiresAt,
          current.verifiedUntil,
          health.expiresAt
        ),
      }
    })
  } catch {
    return deny('unavailable')
  }
}
