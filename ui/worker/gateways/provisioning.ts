import { type Placement, localKey, onComputer } from '../../gateway-placement'

// Revision 1. Billing owns payment verification. This worker consumes only
// its server-side verified order lookup, never webhook or return URL data.
type Host = { computerId: string; gatewayId: string; generation: number }
type Agent = Host & { agentId: string; upstreamAgentId: string }
type Selection = {
  version: 1
  accountId: string
  actorId: string
  requestId: string
  source: { kind: 'template' | 'import'; id: string; revision: string }
  placement: Placement
}
type Quote = Selection & {
  orderId: string
  quoteRevision: string
  currency: string
  recurringMinor?: number
  usageTerms?: string
  amountMinor: number
  validUntil: number
}
type Payment = Quote & {
  paymentState: 'verified'
  eventId: string
  recordedAt: number
}
type Job = {
  quote: Quote
  jobId: string
  state:
    | 'accepted'
    | 'provisioning'
    | 'configuring'
    | 'verifying'
    | 'ready'
    | 'failed'
  host: Host | null
  target: Agent | null
  operationId: string | null
}
type Order = Job | { quote: Quote; accepted: boolean }
type Transaction = {
  get<T>(key: string): Promise<T | undefined>
  put<T>(key: string, value: T): Promise<void>
}
type Services = {
  // Serializable. The job and reservation must commit atomically.
  transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T>
  billing: {
    quote(request: Selection): Promise<Quote>
    accept(orderId: string, actorId: string, revision: string): Promise<Quote>
    verified(orderId: string): Promise<Payment | null>
  }
  // Fresh membership, source trust, grant, capacity, compatibility and
  // Signals decisions for this exact placement. Recheck at provider apply.
  allowed(
    request: Selection,
    host: Host | null,
    reservation?: Readonly<Job>
  ): Promise<boolean>
  // Only an explicitly installed Host provider can reserve a new local VM.
  // It checks the live enrollment, grant, available capacity and operation.
  local?: {
    allowed(request: Selection, reservation?: Readonly<Job>): Promise<boolean>
    // Idempotent by jobId. Reserve a new box in the shared Gateway directory.
    reserve(job: Readonly<Job>): Promise<string>
    dispatch(job: Readonly<Job>): Promise<void>
    inspect(job: Readonly<Job>): Promise<'absent' | 'pending' | 'failed' | Host>
  }
  // Operation IDs are provider idempotency keys. An uncertain dispatch
  // can only be inspected by key, never blindly submitted a second time.
  dispatch(job: Readonly<Job>): Promise<void>
  inspect(job: Readonly<Job>): Promise<'absent' | 'pending' | 'failed' | Host>
  verify(job: Readonly<Job>): Promise<Agent | null>
}
function hostKey(h: Host) {
  return [h.computerId, h.gatewayId, h.generation]
}
function valid(h: Host) {
  return (
    !!h.computerId &&
    !!h.gatewayId &&
    Number.isSafeInteger(h.generation) &&
    h.generation > 0
  )
}
function selection(r: Selection) {
  const p = r.placement
  return JSON.stringify([
    r.version,
    r.accountId,
    r.actorId,
    r.requestId,
    r.source.kind,
    r.source.id,
    r.source.revision,
    p.kind,
    p.kind === 'local'
      ? [...localKey(p), p.draft?.name, p.draft?.grantRevision]
      : p.kind === 'new'
        ? p.offerId
        : hostKey(p.host),
  ])
}
function binding(q: Quote) {
  return JSON.stringify([
    selection(q),
    q.orderId,
    q.quoteRevision,
    q.currency,
    q.amountMinor,
    q.recurringMinor,
    q.usageTerms,
    q.validUntil,
  ])
}
function progress(j: Job) {
  const { version, accountId, orderId } = j.quote
  return {
    version,
    accountId,
    orderId,
    jobId: j.jobId,
    state: j.state,
    target: j.target,
    reason: j.state === 'failed' ? 'build_failed' : null,
  }
}

// The same typed input consumed by tofu/modules/arc-forge-host. No arbitrary
// commands, paths, seed data or sizing overrides travel with an order.
export function hostBuildOrder(job: Readonly<Job>) {
  const { placement, accountId } = job.quote
  if (
    job.state !== 'provisioning' ||
    !job.operationId ||
    !job.host ||
    job.host.gatewayId === 'b2ka0z' ||
    placement.kind !== 'local' ||
    !onComputer(placement, job.host)
  )
    throw new Error('conflict')
  localKey(placement)
  return {
    account_id: accountId,
    box_id: job.host.gatewayId,
    operation_id: job.operationId,
    generation: placement.generation,
    computer_id: placement.computerId,
    offer_id: placement.offerId,
  }
}

export function provisioning(enabled: boolean, services: Services) {
  const { billing } = services
  const transaction = services.transaction.bind(services)
  async function check(
    r: Selection,
    host: Host | null,
    reservation?: Readonly<Job>
  ) {
    if (enabled !== true) throw new Error('unavailable')
    if (r.placement.kind === 'local') {
      localKey(r.placement)
      if (
        !services.local ||
        (host && !onComputer(r.placement, host)) ||
        !(await services.local.allowed(r, reservation))
      )
        throw new Error('denied')
    }
    if (!(await services.allowed(r, host, reservation)))
      throw new Error('denied')
  }
  function placement(r: Selection) {
    return r.placement.kind === 'existing' ? r.placement.host : null
  }
  async function quote(r: Selection) {
    await check(r, placement(r))
    const key = JSON.stringify(['create', r.accountId, r.actorId, r.requestId])
    await transaction(async (tx) => {
      const prior = await tx.get<Selection>(key)
      if (prior && selection(prior) !== selection(r))
        throw new Error('conflict')
      if (!prior) await tx.put(key, r)
    })
    const offer = await billing.quote(r)
    if (selection(offer) !== selection(r)) throw new Error('conflict')
    await transaction(async (tx) => {
      const offered = JSON.stringify([
        'offer',
        r.accountId,
        r.actorId,
        r.requestId,
      ])
      const prior = await tx.get<Quote>(offered)
      if (prior && binding(prior) !== binding(offer))
        throw new Error('conflict')
      if (!prior) await tx.put(offered, offer)
    })
    return offer
  }
  async function accept(q: Quote) {
    await check(q, placement(q))
    const prior = await transaction((tx) =>
      tx.get<Quote>(
        JSON.stringify(['offer', q.accountId, q.actorId, q.requestId])
      )
    )
    if (!prior || binding(prior) !== binding(q)) throw new Error('conflict')
    // Record the intent BEFORE Billing. A lost response can then recover
    // by the same order ID. An intent alone can never authorise a build.
    const key = JSON.stringify(['job', q.accountId, q.orderId])
    await transaction(async (tx) => {
      const old = await tx.get<Order>(key)
      if (old && binding(old.quote) !== binding(q)) throw new Error('conflict')
      if (!old) await tx.put(key, { quote: prior, accepted: false })
    })
    const accepted = await billing.accept(q.orderId, q.actorId, q.quoteRevision)
    if (binding(accepted) !== binding(prior)) throw new Error('conflict')
    await transaction(async (tx) => {
      const old = await tx.get<Order>(key)
      if (!old || binding(old.quote) !== binding(prior))
        throw new Error('conflict')
      if (!('jobId' in old))
        await tx.put(key, { quote: accepted, accepted: true })
    })
  }

  // Status is a read. Never retry acceptance here. Billing must reconcile
  // an unknown outcome before allowing another charge for the same draft.
  async function status(
    accountId: string,
    actorId: string,
    orderId: string,
    revision: string
  ) {
    if (enabled !== true) throw new Error('unavailable')
    const saved = await transaction((tx) =>
      tx.get<Order>(JSON.stringify(['job', accountId, orderId]))
    )
    if (
      !saved ||
      saved.quote.accountId !== accountId ||
      saved.quote.orderId !== orderId ||
      saved.quote.actorId !== actorId
    )
      throw new Error('not_found')
    const job = 'jobId' in saved ? saved : undefined
    await check(saved.quote, job?.host ?? placement(saved.quote), job)
    if (saved.quote.quoteRevision !== revision) throw new Error('conflict')
    if ('jobId' in saved)
      return { state: 'accepted' as const, job: progress(saved) }
    return {
      state: saved.accepted ? ('accepted' as const) : ('unknown' as const),
      job: null,
    }
  }
  // Internal order consumer. Every tick revalidates the accepted terms
  // and entitlement, including recovery after a lost notification.
  async function advance(accountId: string, orderId: string) {
    if (enabled !== true) throw new Error('unavailable')
    const key = JSON.stringify(['job', accountId, orderId])
    const saved = await transaction((tx) => tx.get<Order>(key))
    const q = saved?.quote
    if (!q || q.accountId !== accountId || q.orderId !== orderId)
      throw new Error('not_found')
    const reservation = saved && 'jobId' in saved ? saved : undefined
    await check(q, reservation?.host ?? placement(q), reservation)
    const paid = await billing.verified(orderId)
    if (
      !paid ||
      paid.paymentState !== 'verified' ||
      binding(paid) !== binding(q)
    )
      throw new Error('denied')
    const job = await transaction(async (tx) => {
      const current = await tx.get<Order>(key)
      if (!current || binding(current.quote) !== binding(q))
        throw new Error('conflict')
      if ('jobId' in current) return current
      const created: Job = {
        quote: q,
        jobId: crypto.randomUUID(),
        state: 'accepted',
        target: null,
        host: placement(q),
        operationId: null,
      }
      await tx.put(key, created)
      return created
    })
    await check(q, job.host, job)
    if (job.state === 'failed' || job.state === 'ready') return progress(job)
    async function save(change: Partial<Job>) {
      return transaction(async (tx) => {
        const current = await tx.get<Job>(key)
        if (
          !current ||
          current.jobId !== job.jobId ||
          current.state !== job.state ||
          current.operationId !== job.operationId
        )
          throw new Error('conflict')
        const next = { ...current, ...change }
        await tx.put(key, next)
        return next
      })
    }
    if (job.state === 'accepted' && q.placement.kind === 'local') {
      if (!services.local) throw new Error('denied')
      const gatewayId = await services.local.reserve(job)
      if (gatewayId === 'b2ka0z' || !/^b[0-9a-hjkmnp-tv-z]{5}$/.test(gatewayId))
        throw new Error('conflict')
      const { computerId, generation } = q.placement
      const host = { computerId, gatewayId, generation }
      await check(q, host, job)
      return progress(await save({ state: 'provisioning', host }))
    }
    if (job.state === 'accepted')
      return progress(
        await save({ state: job.host ? 'configuring' : 'provisioning' })
      )
    if (job.state === 'verifying') {
      const agent = await services.verify(job)
      if (!agent) return progress(job)
      if (
        !job.host ||
        !agent.agentId ||
        !agent.upstreamAgentId ||
        JSON.stringify(hostKey(agent)) !== JSON.stringify(hostKey(job.host))
      )
        throw new Error('conflict')
      await check(q, job.host, job)
      return progress(
        await save({
          state: 'ready',
          target: {
            ...job.host,
            agentId: agent.agentId,
            upstreamAgentId: agent.upstreamAgentId,
          },
        })
      )
    }
    const provider =
      q.placement.kind === 'local' && job.state === 'provisioning'
        ? services.local
        : services
    if (!provider) throw new Error('denied')
    if (!job.operationId) {
      const claimed = await save({ operationId: crypto.randomUUID() })
      await check(q, claimed.host, claimed)
      await provider.dispatch(claimed)
      return progress(claimed)
    }
    const result = await provider.inspect(job)
    // Only authoritative absence permits redelivery under the SAME key.
    // Timeouts and eventually consistent misses must remain pending.
    if (result === 'absent') {
      await check(q, job.host, job)
      await provider.dispatch(job)
      return progress(job)
    }
    if (result === 'pending') return progress(job)
    if (result === 'failed') return progress(await save({ state: 'failed' }))
    if (
      !valid(result) ||
      (q.placement.kind === 'local' && !onComputer(q.placement, result)) ||
      (job.host &&
        JSON.stringify(hostKey(result)) !== JSON.stringify(hostKey(job.host)))
    )
      throw new Error('conflict')
    const { computerId, gatewayId, generation } = result
    return progress(
      await save({
        state: job.state === 'provisioning' ? 'configuring' : 'verifying',
        host: { computerId, gatewayId, generation },
        operationId: null,
      })
    )
  }
  return { quote, accept, advance, status }
}
