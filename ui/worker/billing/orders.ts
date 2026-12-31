import Stripe from 'stripe'
import { type Placement, localKey, onComputer } from '../../gateway-placement'
import { idOf, pilotFor, singlePrice } from './reconcile'

// Trusted service boundary, revision 1 (dd722eae). Never deserialize a caller's
// price, placement authority, customer or payment state from a return URL.
type CreateRequest = {
  version: 1
  accountId: string
  actorId: string
  requestId: string
  source: { kind: 'template' | 'import'; id: string; revision: string }
  placement: Placement
}
type Terms = {
  priceId: string
  amountMinor: number
  currency: string
  validUntil: number
  recurringMinor: number
  usageTerms: string
}
type Quote = CreateRequest &
  Omit<Terms, 'priceId'> & { orderId: string; quoteRevision: string }
type Payment = Quote & {
  eventId: string
  paymentState: 'verified'
  recordedAt: number
}
type Snapshot = {
  quote: Quote
  priceId: string
  customer: string
  acceptedAt: number | null
  expired?: true
}

// Access supplies durable, serializable transactions before integration.
// A receipt, its invoice binding and the single Gateways entry commit together.
// Retain the entry across delivery failures and consumer acknowledgements.
type Transaction = {
  get<T>(key: string): Promise<T | undefined>
  put<T>(key: string, value: T): Promise<void>
}
type Services = {
  transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T>
  // Resolve the current owner and exact authorised target on every invocation,
  // including retries. The request comes from Gateways' persisted selection.
  authorized(request: CreateRequest): Promise<boolean>
  // A Local order needs its own entitlement and terms. Never inherit VPS charges.
  // Receipt access is scoped to an account owner, independently of whether
  // a previously selected computer is still enrolled.
  canReadHostReceipt?(accountId: string, actorId: string): Promise<boolean>
  localTerms?(request: CreateRequest): Promise<Terms>
  price(request: CreateRequest): Promise<Terms>
  // Reload the invoice and resolve its payments, intent and latest charge.
  // Return null for ambiguous, reversed or unsettled payments.
  settledInvoice(invoiceId: string): Promise<Stripe.Invoice | null>
  // Current server entitlement for this exact selection and revision.
  entitled?(quote: Quote): Promise<boolean>
  webhookSecret: string
}

function selection(request: CreateRequest) {
  const { source, placement } = request
  const target =
    placement.kind === 'local'
      ? localKey(placement)
      : placement.kind === 'new'
        ? [placement.offerId]
        : [
            placement.host.computerId,
            placement.host.gatewayId,
            String(placement.host.generation),
          ]
  if (
    request.version !== 1 ||
    !['template', 'import'].includes(source.kind) ||
    !['new', 'existing', 'local'].includes(placement.kind) ||
    (placement.kind === 'existing' &&
      (!Number.isSafeInteger(placement.host.generation) ||
        placement.host.generation < 1)) ||
    ![
      request.actorId,
      request.requestId,
      source.id,
      source.revision,
      ...target,
    ].every((v) => typeof v === 'string' && v.trim().length > 0)
  )
    throw new Error('invalid')
  return JSON.stringify([
    source.kind,
    source.id,
    source.revision,
    placement.kind,
    ...(placement.kind === 'local'
      ? [placement.draft?.name, placement.draft?.grantRevision]
      : []),
    ...target,
  ])
}

// No live webhook registration or provider writes. Only an explicitly selected
// sandbox organisation can use the adapter until Access allocates storage.
export function sandboxBilling(
  accountId: string,
  setting: string | undefined,
  services: Services
) {
  const pilot = pilotFor(accountId, setting)
  if (!pilot || pilot.live || !services.webhookSecret)
    throw new Error('unavailable')
  const { customer } = pilot
  const key = (...parts: string[]) => JSON.stringify(['billing-v1', ...parts])
  const orderKey = (orderId: string) => key('order', accountId, orderId)
  const verifiedKey = (orderId: string) => key('verified', accountId, orderId)
  async function check(request: CreateRequest) {
    if (
      (request.placement.kind === 'local' && !services.localTerms) ||
      request.accountId !== accountId ||
      !(await services.authorized(request))
    )
      throw new Error('denied')
  }
  async function load(orderId: string) {
    const saved = await services.transaction((tx) =>
      tx.get<Snapshot>(orderKey(orderId))
    )
    if (
      !saved ||
      saved.customer !== customer ||
      saved.quote.accountId !== accountId ||
      saved.quote.orderId !== orderId
    )
      throw new Error('not_found')
    await check(saved.quote)
    return saved
  }

  async function quote(request: CreateRequest): Promise<Quote> {
    await check(request)
    const input = selection(request)
    const retry = key('quote', accountId, request.actorId, request.requestId)
    const replay = (saved: Snapshot) => {
      if (saved.customer !== customer || selection(saved.quote) !== input)
        throw new Error('conflict')
      if (saved.quote.validUntil <= Date.now()) throw new Error('expired')
      return saved.quote
    }
    const existing = await services.transaction((tx) => tx.get<Snapshot>(retry))
    if (existing) return replay(existing)
    const {
      priceId,
      amountMinor,
      currency,
      validUntil,
      recurringMinor,
      usageTerms,
    } =
      request.placement.kind === 'local'
        ? await services.localTerms!(request)
        : await services.price(request)
    if (
      (request.placement.kind === 'existing' && recurringMinor !== 0) ||
      !priceId ||
      !usageTerms ||
      !/^[A-Z]{3}$/.test(currency) ||
      ![amountMinor, recurringMinor, validUntil].every(
        (n) => Number.isSafeInteger(n) && n >= 0
      )
    )
      throw new Error('invalid')
    const { version, actorId, requestId, source, placement } = request
    const offer: Quote = {
      version,
      accountId,
      actorId,
      requestId,
      source,
      placement,
      orderId: crypto.randomUUID(),
      quoteRevision: crypto.randomUUID(),
      amountMinor,
      currency,
      validUntil,
      recurringMinor,
      usageTerms,
    }
    return services.transaction(async (tx) => {
      const winner = await tx.get<Snapshot>(retry)
      if (winner) return replay(winner)
      if (validUntil <= Date.now()) throw new Error('expired')
      const saved: Snapshot = {
        quote: offer,
        customer,
        priceId,
        acceptedAt: null,
      }
      await tx.put(retry, saved)
      await tx.put(orderKey(offer.orderId), saved)
      return offer
    })
  }

  async function accept(orderId: string, actorId: string, revision: string) {
    const { quote } = await load(orderId)
    if (quote.actorId !== actorId) throw new Error('denied')
    if (quote.quoteRevision !== revision) throw new Error('conflict')
    return services.transaction(async (tx) => {
      const saved = await tx.get<Snapshot>(orderKey(orderId))
      if (
        !saved ||
        saved.quote.quoteRevision !== revision ||
        saved.customer !== customer
      )
        throw new Error('conflict')
      if (saved.acceptedAt === null) {
        const now = Date.now()
        if (saved.expired || now >= quote.validUntil) throw new Error('expired')
        await tx.put(orderKey(orderId), { ...saved, acceptedAt: now })
      }
      return quote
    })
  }

  async function verifyInvoice(
    quote: Quote,
    priceId: string,
    invoiceId: string,
    original?: Stripe.Invoice
  ) {
    // Zero-due orders require the separate server entitlement check.
    if (quote.amountMinor === 0) throw new Error('unavailable')
    const fresh = await services.settledInvoice(invoiceId)
    if (!fresh) throw new Error('unavailable')
    for (const invoice of original ? [original, fresh] : [fresh]) {
      if (
        invoice.id !== invoiceId ||
        invoice.livemode !== false ||
        invoice.status !== 'paid' ||
        invoice.metadata?.account_id !== accountId ||
        invoice.metadata.order_id !== quote.orderId ||
        invoice.metadata.quote_revision !== quote.quoteRevision ||
        idOf(invoice.customer) !== customer ||
        invoice.currency !== quote.currency.toLowerCase() ||
        invoice.amount_paid !== quote.amountMinor ||
        invoice.amount_due !== quote.amountMinor ||
        invoice.amount_remaining !== 0 ||
        invoice.post_payment_credit_notes_amount !== 0 ||
        (invoice.amount_paid_off_stripe !== undefined &&
          invoice.amount_paid_off_stripe !== 0) ||
        !singlePrice(invoice, priceId)
      )
        throw new Error('conflict')
    }
    // An invoice can be marked paid manually. Require one complete Stripe
    // payment for this invoice, independent of the signed notification.
    const payment = fresh.payments?.data[0]
    const intent = payment?.payment.payment_intent
    if (
      fresh.payments?.has_more !== false ||
      fresh.payments.data.length !== 1 ||
      !payment ||
      payment.status !== 'paid' ||
      payment.livemode !== false ||
      idOf(payment.invoice) !== invoiceId ||
      payment.amount_paid !== quote.amountMinor ||
      payment.currency !== fresh.currency ||
      payment.payment.type !== 'payment_intent' ||
      !intent ||
      typeof intent === 'string' ||
      !intent.id ||
      intent.livemode !== false ||
      intent.status !== 'succeeded' ||
      intent.amount_received !== quote.amountMinor ||
      intent.currency !== fresh.currency ||
      idOf(intent.customer) !== customer
    )
      throw new Error('conflict')
    const charge = intent.latest_charge
    if (
      !charge ||
      typeof charge === 'string' ||
      charge.livemode !== false ||
      idOf(charge.payment_intent) !== intent.id ||
      idOf(charge.customer) !== customer ||
      charge.status !== 'succeeded' ||
      charge.currency !== fresh.currency ||
      charge.amount_captured !== quote.amountMinor ||
      charge.amount_refunded !== 0 ||
      charge.disputed !== false
    )
      throw new Error('conflict')
  }

  async function receive(payload: string, signature: string) {
    let event: Stripe.Event
    try {
      event = await Stripe.webhooks.constructEventAsync(
        payload,
        signature,
        services.webhookSecret,
        300,
        Stripe.createSubtleCryptoProvider()
      )
    } catch {
      throw new Error('invalid')
    }
    if (
      event.type !== 'invoice.paid' ||
      event.livemode !== false ||
      event.account ||
      !event.id
    )
      throw new Error('invalid')
    const original = event.data.object
    if (
      original.livemode !== false ||
      !original.id ||
      original.metadata?.account_id !== accountId ||
      !original.metadata.order_id
    )
      throw new Error('invalid')
    const orderId = original.metadata.order_id
    const { quote, priceId, acceptedAt } = await load(orderId)
    if (acceptedAt === null || acceptedAt >= quote.validUntil)
      throw new Error('conflict')
    await verifyInvoice(quote, priceId, original.id, original)
    const payment: Payment = {
      ...quote,
      eventId: event.id,
      paymentState: 'verified',
      recordedAt: Date.now(),
    }
    const invoiceId = original.id
    await check(quote)
    return services.transaction(async (tx) => {
      const receipt = key('event', event.id)
      const invoice = key('invoice', invoiceId)
      const order = verifiedKey(orderId)
      const binding = key(accountId, orderId, invoiceId)
      const prior = await tx.get<string>(receipt)
      const owner = await tx.get<string>(invoice)
      const existing = await tx.get<{ invoiceId: string }>(order)
      if (
        (prior && prior !== binding) ||
        (owner && owner !== binding) ||
        (existing && existing.invoiceId !== invoiceId)
      )
        throw new Error('conflict')
      if (!prior) await tx.put(receipt, binding)
      if (existing) return null
      await tx.put(invoice, binding)
      await tx.put(order, { invoiceId, payment })
      return payment
    })
  }

  // Gateways may recover a lost notification by order ID. The consumer
  // keys its durable job on (accountId,orderId), never the event ID.
  async function verified(orderId: string) {
    const { quote, priceId, acceptedAt } = await load(orderId)
    if (acceptedAt === null) return null
    if (quote.amountMinor === 0) {
      // A zero amount is never proof of entitlement. Recheck on every
      // lookup, even if a previous check created the order entry.
      if (!services.entitled || (await services.entitled(quote)) !== true)
        return null
      await check(quote)
      const payment: Payment = {
        ...quote,
        eventId: 'entitlement:' + quote.orderId,
        paymentState: 'verified',
        recordedAt: Date.now(),
      }
      return services.transaction(async (tx) => {
        const key = verifiedKey(orderId)
        const prior = await tx.get<{ payment: Payment }>(key)
        if (prior) return prior.payment
        await tx.put(key, { invoiceId: null, payment })
        return payment
      })
    }
    const entry = await services.transaction((tx) =>
      tx.get<{ invoiceId: string; payment: Payment }>(verifiedKey(orderId))
    )
    if (!entry) return null
    await verifyInvoice(quote, priceId, entry.invoiceId)
    return entry.payment
  }
  // Internal output from Gateways.advance only. Preserve the historical
  // settlement link even if a later refund blocks further provisioning.
  // This receipt never authorizes a charge, refund or another dispatch.
  async function recordFulfilment(job: {
    version: 1
    accountId: string
    orderId: string
    jobId: string
    state:
      | 'accepted'
      | 'provisioning'
      | 'configuring'
      | 'verifying'
      | 'ready'
      | 'failed'
    target: {
      computerId: string
      gatewayId: string
      generation: number
      agentId: string
      upstreamAgentId: string
    } | null
  }) {
    const { orderId, jobId, state, target } = structuredClone(job)
    const states = [
      'accepted',
      'provisioning',
      'configuring',
      'verifying',
      'ready',
      'failed',
    ]
    if (
      job.version !== 1 ||
      job.accountId !== accountId ||
      !orderId ||
      !jobId ||
      !states.includes(state) ||
      (state === 'ready'
        ? !target?.agentId ||
          !target.upstreamAgentId ||
          !target.computerId ||
          !target.gatewayId ||
          !Number.isSafeInteger(target.generation) ||
          target.generation < 1
        : target !== null)
    )
      throw new Error('invalid')
    return services.transaction(async (tx) => {
      const entry = await tx.get<{ payment: Payment }>(verifiedKey(orderId))
      const payment = entry?.payment
      if (
        !payment ||
        payment.accountId !== accountId ||
        payment.orderId !== orderId ||
        payment.paymentState !== 'verified'
      )
        throw new Error('conflict')
      if (
        target &&
        payment.placement.kind === 'local' &&
        !onComputer(payment.placement, target)
      )
        throw new Error('conflict')
      if (target && payment.placement.kind === 'existing') {
        const h = payment.placement.host
        if (
          h.computerId !== target.computerId ||
          h.gatewayId !== target.gatewayId ||
          h.generation !== target.generation
        )
          throw new Error('conflict')
      }
      const receipt = {
        accountId,
        orderId,
        jobId,
        quoteRevision: payment.quoteRevision,
        state,
        target: target
          ? [
              target.computerId,
              target.gatewayId,
              target.generation,
              target.agentId,
              target.upstreamAgentId,
            ]
          : null,
      }
      const id = key('fulfilment', accountId, orderId)
      const prior = await tx.get<typeof receipt>(id)
      const jobKey = key('job', jobId)
      const binding = key(accountId, orderId)
      const owner = await tx.get<string>(jobKey)
      if (owner && owner !== binding) throw new Error('conflict')
      if (prior) {
        if (
          prior.jobId !== jobId ||
          prior.quoteRevision !== payment.quoteRevision
        )
          throw new Error('conflict')
        if (prior.state === state) {
          if (JSON.stringify(prior.target) !== JSON.stringify(receipt.target))
            throw new Error('conflict')
          return prior
        }
        if (prior.state === 'ready' || prior.state === 'failed') {
          if (state === 'ready' || state === 'failed')
            throw new Error('conflict')
          return prior
        }
        if (states.indexOf(state) < states.indexOf(prior.state)) return prior
      }
      if (!owner) await tx.put(jobKey, binding)
      await tx.put(id, receipt)
      return receipt
    })
  }
  async function acceptance(
    orderId: string,
    actorId: string,
    revision: string
  ) {
    if (!(await services.canReadHostReceipt?.(accountId, actorId)))
      throw new Error('denied')
    return services.transaction(async (tx) => {
      const now = Date.now()
      const snapshot = await tx.get<Snapshot>(orderKey(orderId))
      if (
        !snapshot ||
        snapshot.customer !== customer ||
        snapshot.quote.accountId !== accountId ||
        snapshot.quote.orderId !== orderId ||
        snapshot.quote.placement.kind !== 'local' ||
        snapshot.quote.actorId !== actorId ||
        snapshot.quote.quoteRevision !== revision
      )
        throw new Error('denied')
      if (snapshot.acceptedAt !== null) return 'accepted' as const
      if (snapshot.expired) return 'expired-unaccepted' as const
      if (snapshot.quote.validUntil > now) return 'unknown' as const
      // Write the same row as accept so a serializable store cannot commit
      // both decisions when a pre-deadline acceptance is still in flight.
      await tx.put(orderKey(orderId), { ...snapshot, expired: true })
      return 'expired-unaccepted' as const
    })
  }
  return { quote, accept, acceptance, receive, verified, recordFulfilment }
}
