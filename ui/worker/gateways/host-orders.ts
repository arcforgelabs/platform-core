import type { HostOrders } from '../routes/host-orders'
import type { provisioning } from './provisioning'

type Services = Parameters<typeof provisioning>[1]
type Jobs = ReturnType<typeof provisioning>
type User = Parameters<HostOrders['load']>[0]
type Directory = Omit<Awaited<ReturnType<HostOrders['load']>>, 'pending'>
type Offer = Awaited<ReturnType<Jobs['quote']>>
type Saved = {
  offer: Offer
  name: string
  placement: Parameters<HostOrders['quote']>[1]['placement']
}
const key = (u: User, order?: string) =>
  JSON.stringify(['host-orders', u.accountId, u.actorId, order])
function terms(q: Offer) {
  const {
    orderId,
    quoteRevision,
    currency,
    validUntil,
    amountMinor,
    recurringMinor,
    usageTerms,
  } = q
  if (recurringMinor === undefined || !usageTerms)
    throw new Error('unavailable')
  return {
    orderId,
    quoteRevision,
    currency,
    validUntil,
    amountMinor,
    recurringMinor,
    usageTerms,
  }
}

// Backend for the private Console binding. The deployment supplies its
// directory, serializable store and the same Billing instance used by jobs.
export function hostOrders(services: {
  jobs: Jobs
  transaction: Services['transaction']
  directory(user: User): Promise<Directory>
  acceptance(
    orderId: string,
    actorId: string,
    revision: string
  ): Promise<'accepted' | 'expired-unaccepted' | 'unknown'>
}): HostOrders {
  const { jobs } = services
  async function finish(
    user: User,
    order: string,
    revision: string,
    received = false
  ) {
    const result = await services.acceptance(order, user.actorId, revision)
    // The browser explicitly acknowledges a confirmed order. A lost HTTP
    // response must leave it visible after a reload.
    if (result === 'expired-unaccepted' || (received && result === 'accepted'))
      await services.transaction(async (tx) => {
        const pending = await tx.get<Saved>(key(user))
        if (
          pending?.offer.orderId === order &&
          pending.offer.quoteRevision === revision
        )
          await tx.put(key(user), null)
      })
    return result
  }
  return {
    async load(user) {
      const directory = await services.directory(user)
      const record = await services.transaction((tx) =>
        tx.get<Saved>(key(user))
      )
      const pending = record
        ? {
            quote: terms(record.offer),
            name: record.name,
            placement: record.placement,
          }
        : null
      return { ...directory, pending }
    },
    async quote(user, input) {
      const { placement, requestId, source, name, grantRevision } = input
      const offer = await jobs.quote({
        ...user,
        version: 1,
        requestId,
        source,
        placement: { ...placement, draft: { name, grantRevision } },
      })
      const quote = terms(offer)
      await services.transaction(async (tx) => {
        if (await tx.get(key(user))) throw new Error('conflict')
        await tx.put(key(user, offer.orderId), { offer, name, placement })
      })
      return quote
    },
    async accept(user, order, revision) {
      const record = await services.transaction(async (tx) => {
        const saved = await tx.get<Saved>(key(user, order))
        if (!saved || saved.offer.quoteRevision !== revision)
          throw new Error('not_found')
        const pending = await tx.get<Saved>(key(user))
        if (pending) throw new Error('conflict')
        await tx.put(key(user), saved)
        return saved
      })
      await jobs.accept(record.offer)
      const result = await finish(user, order, revision)
      if (result === 'unknown') throw new Error('unavailable')
      return result
    },
    async acknowledge(user, order, revision) {
      const saved = await services.transaction((tx) =>
        tx.get<Saved>(key(user, order))
      )
      if (!saved || saved.offer.quoteRevision !== revision)
        throw new Error('not_found')
      if ((await finish(user, order, revision, true)) !== 'accepted')
        throw new Error('conflict')
    },
    async status(user, order, revision) {
      const saved = await services.transaction((tx) =>
        tx.get<Saved>(key(user, order))
      )
      if (!saved || saved.offer.quoteRevision !== revision)
        throw new Error('not_found')
      return finish(user, order, revision)
    },
  }
}
