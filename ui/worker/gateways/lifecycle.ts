// #814. Only the server's existing owner-authorised runner requests enter
// this adapter. Cancellation is a billing request, never a removal command.
type Host = {
  accountId: string
  computerId: string
  gatewayId: string
  generation: number
}
type Request = Host & {
  actorId: string
  requestId: string
  orderId: string
} & (
    { kind: 'resize'; sku: string; quoteRevision: string } | { kind: 'cancel' }
  )
type RecordState = {
  request: Request
  operationId: string
  state: 'pending' | 'confirmed' | 'failed'
}
type Services = {
  transaction<T>(
    fn: (tx: {
      get<V>(key: string): Promise<V | undefined>
      put<V>(key: string, value: V): Promise<void>
    }) => Promise<T>
  ): Promise<T>
  // Resolve the paid order and current generation from the server. Verify
  // the same owner and whole-host rights even on replay. Never infer this
  // from the agent, submitted IDs or a payment event alone.
  owns: (request: Request) => Promise<boolean>
  // Reconcile open builds, archive/removal, price and capacity before apply.
  // The runner must repeat this under its machine lock at provider execution.
  allowed: (request: Request) => Promise<boolean>
  // Idempotent by operationId. Unknown or eventually consistent misses are
  // pending. Only confirmed absence may lead to same-key submission.
  inspect: (operation: RecordState) => Promise<'absent' | RecordState['state']>
  // Runner atomically fences future submission of an unused operation ID.
  sealAbsent: (op: RecordState) => Promise<boolean>
  submit: (operation: RecordState) => Promise<void>
}
function input(r: Request) {
  return JSON.stringify([
    r.accountId,
    r.actorId,
    r.requestId,
    r.orderId,
    r.computerId,
    r.gatewayId,
    r.generation,
    r.kind,
    ...(r.kind === 'resize' ? [r.sku, r.quoteRevision] : []),
  ])
}
export function lifecycle(enabled: boolean, services: Services) {
  async function reconcile(request: Request) {
    if (enabled !== true) throw new Error('unavailable')
    const {
      accountId,
      actorId,
      requestId,
      computerId,
      gatewayId,
      generation,
      orderId,
      kind,
    } = request
    if (
      (kind !== 'cancel' && kind !== 'resize') ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      ![
        accountId,
        actorId,
        requestId,
        computerId,
        gatewayId,
        orderId,
        ...(kind === 'resize' ? [request.sku, request.quoteRevision] : []),
      ].every((v) => typeof v === 'string' && v.trim())
    )
      throw new Error('invalid')
    const scope = {
      accountId,
      actorId,
      requestId,
      computerId,
      gatewayId,
      generation,
      orderId,
    }
    const r: Request =
      kind === 'resize'
        ? {
            ...scope,
            kind,
            sku: request.sku,
            quoteRevision: request.quoteRevision,
          }
        : { ...scope, kind }
    if (!(await services.owns(r))) throw new Error('not_found')
    const key = JSON.stringify(['lifecycle', accountId, actorId, requestId])
    const lock = JSON.stringify(['active', accountId, computerId])
    const known = await services.transaction((tx) => tx.get<RecordState>(key))
    if (!known && !(await services.allowed(r))) throw new Error('denied')
    const op = await services.transaction(async (tx) => {
      const prior = await tx.get<RecordState>(key)
      if (prior) {
        if (input(prior.request) !== input(r)) throw new Error('conflict')
        return prior
      }
      if (await tx.get<string | null>(lock)) throw new Error('conflict')
      const next: RecordState = {
        request: r,
        operationId: crypto.randomUUID(),
        state: 'pending',
      }
      await tx.put(key, next)
      await tx.put(lock, next.operationId)
      return next
    })
    if (op.state !== 'pending') return op.state
    const result = await services.inspect(op)
    if (result === 'pending') return result
    if (result === 'absent') {
      if (!(await services.owns(r)) || !(await services.allowed(r))) {
        if (await services.sealAbsent(op)) await settle(op, key, lock, 'failed')
        throw new Error('denied')
      }
      const active = await services.transaction((tx) => tx.get<string>(lock))
      if (active !== op.operationId) throw new Error('conflict')
      await services.submit(op)
      return 'pending'
    }
    const outcome = await settle(op, key, lock, result)
    if (!(await services.owns(r))) throw new Error('not_found')
    return outcome
  }
  // Trusted recovery only. Never expose this function as a customer read.
  // It cannot submit work or return operation details to a former owner.
  async function recover(
    accountId: string,
    actorId: string,
    requestId: string
  ) {
    if (enabled !== true) throw new Error('unavailable')
    const key = JSON.stringify(['lifecycle', accountId, actorId, requestId])
    const op = await services.transaction((tx) => tx.get<RecordState>(key))
    if (!op || op.state !== 'pending') return
    const lock = JSON.stringify(['active', accountId, op.request.computerId])
    const result = await services.inspect(op)
    if (result === 'pending') return
    if (result === 'absent') {
      // Recovery retires an abandoned claim only after the runner fences
      // the key against late dispatch. An in-flight claim remains pending.
      if (!(await services.sealAbsent(op))) return
      await settle(op, key, lock, 'failed')
    } else await settle(op, key, lock, result)
  }
  return { reconcile, recover }

  async function settle(
    op: RecordState,
    key: string,
    lock: string,
    result: 'confirmed' | 'failed'
  ) {
    if (result !== 'confirmed' && result !== 'failed')
      throw new Error('unavailable')
    return services.transaction(async (tx) => {
      const latest = await tx.get<RecordState>(key)
      if (!latest || latest.operationId !== op.operationId)
        throw new Error('conflict')
      if (latest.state !== 'pending') return latest.state
      if ((await tx.get<string>(lock)) !== op.operationId)
        throw new Error('conflict')
      await tx.put(key, { ...latest, state: result })
      await tx.put(lock, null)
      return result
    })
  }
}
