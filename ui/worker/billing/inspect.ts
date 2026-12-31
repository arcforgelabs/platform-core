import { compareMigration, type MigrationEvidence } from './migration'
import { sandboxReader } from './provider'
import { idOf } from './reconcile'

// Server-only, bounded to a single test customer. A clean read is a point-in-time
// cross-check of supplied evidence, never a reservation or collection permit.
export async function inspectSandbox(
  env: Parameters<typeof sandboxReader>[0],
  evidence: MigrationEvidence
) {
  const hold = (reason: string) => ({ state: 'review' as const, reason })
  const e = structuredClone(evidence)
  const setting = env.BILLING_SHADOW
  const comparison = compareMigration(setting, e, Date.now())
  if (comparison.state !== 'matched') return comparison
  if (e.verifiedCustomers.length !== 1 || e.legacy.length > 20)
    return hold('inventory')
  try {
    const { stripe, pilot, checkAccount } = sandboxReader(env, e.accountId)
    await checkAccount()
    const customer = pilot.customer
    const record = await stripe.customers.retrieve(customer)
    if (record.deleted || record.livemode !== false || record.id !== customer)
      return hold('customer')
    // A future schedule need not have a subscription yet.
    const schedules = await stripe.subscriptionSchedules.list({
      customer,
      limit: 100,
    })
    if (
      schedules.has_more !== false ||
      schedules.data.some(
        (schedule) =>
          schedule.livemode !== false ||
          idOf(schedule.customer) !== customer ||
          !['released', 'completed', 'canceled'].includes(schedule.status)
      )
    )
      return hold('schedule')
    const page = await stripe.subscriptions.list({
      customer,
      status: 'all',
      limit: 100,
    })
    const remaining = new Set(e.legacy.map((row) => row.subscription))
    if (page.has_more !== false || !remaining.has(e.targetSubscription))
      return hold('inventory')
    for (const sub of page.data) {
      if (
        sub.livemode !== false ||
        idOf(sub.customer) !== customer ||
        !remaining.delete(sub.id) ||
        sub.schedule ||
        sub.pause_collection ||
        sub.pending_update ||
        sub.items.has_more !== false ||
        sub.currency !== e.currency.toLowerCase()
      )
        return hold('inventory')
      const lines = e.legacy.filter((row) => row.subscription === sub.id)
      if (lines.length !== sub.items.data.length) return hold('items')
      for (const line of lines) {
        const item = sub.items.data.find((i) => i.id === line.scheduleItemId)
        if (
          !item ||
          item.subscription !== sub.id ||
          item.price.livemode !== false ||
          item.price.id !== line.priceId ||
          item.quantity !== 1 ||
          item.current_period_end * 1000 !== line.paidThrough
        )
          return hold('items')
        if (sub.id === e.targetSubscription) {
          if (
            sub.status !== 'active' ||
            sub.cancel_at_period_end !== false ||
            sub.cancel_at !== null
          )
            return hold('canonical')
        } else if (!(
          (sub.status === 'canceled' &&
            sub.ended_at !== null &&
            sub.ended_at * 1000 === line.paidThrough) ||
          (sub.status === 'active' &&
            sub.cancel_at_period_end === true &&
            sub.cancel_at !== null &&
            sub.cancel_at * 1000 === line.paidThrough &&
            line.paidThrough > Date.now())
        ))
          return hold('renewal')
      }
    }
    if (remaining.size) return hold('inventory')
    const items = await stripe.invoiceItems.list({
      customer,
      pending: true,
      limit: 1,
    })
    if (items.has_more !== false || items.data.length)
      return hold('pending_items')
    for (const status of ['draft', 'open', 'uncollectible'] as const) {
      const invoices = await stripe.invoices.list({
        customer,
        status,
        limit: 1,
      })
      if (invoices.has_more !== false || invoices.data.length)
        return hold('invoice')
    }
    if (Date.now() >= e.validUntil) return hold('expired')
    return {
      state: 'observed' as const,
      revision: e.revision,
      observedAt: Date.now(),
    }
  } catch {
    return hold('provider')
  }
}
