import { hostOrders } from './host-orders'
import { hostBuildOrder, provisioning } from './provisioning'

type Services = Parameters<typeof provisioning>[1]
type Local = NonNullable<Services['local']>
type Job = Parameters<Local['dispatch']>[0]
type Order = ReturnType<typeof hostBuildOrder>
type Device = Pick<Order, 'account_id' | 'computer_id' | 'generation'>
type Receipt = {
  order: Order
  jobId: string
  orderId: string
  state: 'queued' | 'staged' | 'allocated' | 'failed'
}
type Tx = Parameters<Parameters<Services['transaction']>[0]>[0]
const queue = (d: Device) =>
  JSON.stringify([
    'host-delivery-v1',
    d.account_id,
    d.computer_id,
    d.generation,
  ])
const row = (d: Device, op: string) =>
  JSON.stringify([
    'host-operation-v1',
    d.account_id,
    d.computer_id,
    d.generation,
    op,
  ])
function same(a: Order, b: Order) {
  return (
    a.account_id === b.account_id &&
    a.computer_id === b.computer_id &&
    a.generation === b.generation &&
    a.box_id === b.box_id &&
    a.operation_id === b.operation_id &&
    a.offer_id === b.offer_id
  )
}

// Internal only. The transport supplies authenticated device identity. Current
// owner, grant, enrollment and entitlement must be read in this transaction.
function hostDelivery(services: {
  transaction: Services['transaction']
  current(tx: Tx, job: Job): Promise<boolean>
}) {
  const { transaction, current } = services
  async function live(tx: Tx, r: Receipt, skipDenied = false) {
    const job = await tx.get<Job>(
      JSON.stringify(['job', r.order.account_id, r.orderId])
    )
    if (
      !job ||
      job.jobId !== r.jobId ||
      job.quote.accountId !== r.order.account_id ||
      job.quote.orderId !== r.orderId ||
      job.state !== 'provisioning' ||
      !same(hostBuildOrder(job), r.order)
    )
      throw new Error('denied')
    if (!(await current(tx, job))) {
      if (skipDenied) return null
      throw new Error('denied')
    }
    return job
  }
  const dispatch: Local['dispatch'] = async (job) => {
    const order = hostBuildOrder(job)
    await transaction(async (tx) => {
      const key = row(order, order.operation_id)
      const prior = await tx.get<Receipt>(key)
      const r: Receipt = {
        order,
        jobId: job.jobId,
        orderId: job.quote.orderId,
        state: 'queued',
      }
      await live(tx, r)
      if (prior) {
        if (
          prior.jobId !== r.jobId ||
          prior.orderId !== r.orderId ||
          !same(prior.order, order)
        )
          throw new Error('conflict')
        return
      }
      const pending = (await tx.get<string[]>(queue(order))) ?? []
      await tx.put(key, r)
      await tx.put(queue(order), [...pending, order.operation_id])
    })
  }
  const inspect: Local['inspect'] = async (job) => {
    const order = hostBuildOrder(job)
    return transaction(async (tx) => {
      const r = await tx.get<Receipt>(row(order, order.operation_id))
      if (!r) return 'absent' as const
      if (r.jobId !== job.jobId || !same(r.order, order))
        throw new Error('conflict')
      const saved = await live(tx, r)
      if (r.state === 'allocated') return saved!.host!
      return r.state === 'failed' ? ('failed' as const) : ('pending' as const)
    })
  }
  // Polling is a read. Until staging is acknowledged, a lost reply returns the
  // same operation. Do not expose an owner's name, credentials or command text.
  type Guard = (tx: Tx) => Promise<void>
  async function poll(device: Device, guard?: Guard) {
    return transaction(async (tx) => {
      await guard?.(tx)
      const pending = (await tx.get<string[]>(queue(device))) ?? []
      for (const id of pending) {
        const r = await tx.get<Receipt>(row(device, id))
        if (!r || r.state !== 'queued') continue
        if (await live(tx, r, true)) return r.order
      }
      return null
    })
  }
  async function transition(
    device: Device,
    order: Order,
    next: Receipt['state'],
    guard?: Guard
  ) {
    return transaction(async (tx) => {
      await guard?.(tx)
      const key = row(device, order.operation_id)
      const r = await tx.get<Receipt>(key)
      if (!r || !same(r.order, order)) throw new Error('conflict')
      // The allocator may have finished while the relay was offline. Confirm
      // the exact earlier staging receipt without reopening the operation.
      if (
        next === 'staged' &&
        (r.state === 'allocated' || r.state === 'failed')
      )
        return
      if (r.state === next) {
        if (next === 'staged') await live(tx, r)
        return
      }
      if (r.state !== (next === 'staged' ? 'queued' : 'staged'))
        throw new Error('conflict')
      await live(tx, r)
      await tx.put(key, { ...r, state: next })
      if (next === 'staged') {
        const ids = (await tx.get<string[]>(queue(device))) ?? []
        await tx.put(
          queue(device),
          ids.filter((id) => id !== order.operation_id)
        )
      }
    })
  }
  return {
    provider: { dispatch, inspect },
    device: {
      poll,
      staged: (device: Device, order: Order, guard?: Guard) =>
        transition(device, order, 'staged', guard),
    },
    // Only the trusted allocator may read a staged order for apply or report
    // checked VM readback. A staging receipt alone never advances provisioning.
    allocator: {
      async authorize(order: Order) {
        return transaction(async (tx) => {
          const r = await tx.get<Receipt>(row(order, order.operation_id))
          if (!r || r.state !== 'staged' || !same(r.order, order))
            throw new Error('denied')
          await live(tx, r)
          return r.order
        })
      },
      complete: (order: Order, state: 'allocated' | 'failed') =>
        transition(order, order, state),
    },
  }
}

// Wire one account's private order service to the same transaction domain
// as provisioning. Only orders may be exposed to the Console binding.
export function connectHost(
  services: Omit<Services, 'local'> & {
    local: Pick<Local, 'allowed' | 'reserve'>
    current: Parameters<typeof hostDelivery>[0]['current']
    directory: Parameters<typeof hostOrders>[0]['directory']
    billing: Services['billing'] &
      Pick<Parameters<typeof hostOrders>[0], 'acceptance'>
  }
) {
  const { transaction, current, directory, billing } = services
  const { provider, device, allocator } = hostDelivery({ transaction, current })
  const jobs = provisioning(true, {
    ...services,
    local: { ...services.local, ...provider },
  })
  const orders = hostOrders({
    jobs,
    transaction,
    directory,
    acceptance: billing.acceptance,
  })
  return { orders, device, allocator, advance: jobs.advance }
}
