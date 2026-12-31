import type { ConsoleDb } from '../db'
import { compareMigration, type MigrationEvidence } from './migration'
import { bindCustomer, bindIdentities, sandboxTransaction } from './store'

// Trusted test inventory only. Re-evaluate the whole snapshot on retry,
// including in-flight invoices, before consulting any prior comparison.
// A stored match is audit evidence only and never grants collection authority.
export async function rehearseMigration(
  db: ConsoleDb,
  setting: string | undefined,
  snapshot: MigrationEvidence,
  metronome: {
    accountId: string
    customer: string
    contract: string
    live: false
  }
) {
  const e = structuredClone(snapshot)
  const { accountId, draft } = e
  const meter = { ...metronome }
  const hold = (reason: string) => ({ state: 'review' as const, reason })
  if (
    meter.live !== false ||
    meter.accountId !== accountId ||
    !meter.customer?.trim() ||
    !meter.contract?.trim()
  )
    return hold('ownership')
  const comparison = compareMigration(setting, e, Date.now())
  if (comparison.state !== 'matched') return comparison
  const bytes = new TextEncoder().encode(JSON.stringify([e, meter]))
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  ).join('.')
  const run = sandboxTransaction(db, accountId, setting)
  try {
    await run(async (tx) => {
      await bindCustomer(tx, accountId, draft.customer)
      const canonical = JSON.stringify([
        draft.customer,
        draft.subscription,
        meter.customer,
        meter.contract,
      ])
      const claims: [string, string, string][] = [
        ['canonical', accountId, canonical],
        ['subscription', draft.subscription, draft.customer],
        ['meterCustomer', meter.customer, accountId],
        ['contract', meter.contract, meter.customer],
      ]
      for (const row of e.verifiedCustomers)
        claims.push(['customer', row.customer, accountId])
      for (const row of e.legacy)
        claims.push(
          ['subscription', row.subscription, row.customer],
          ['legacyOrder', row.orderId, row.subscription],
          [
            'paidLine',
            row.paidLineId,
            JSON.stringify([
              row.orderId,
              row.kind,
              row.resourceId,
              row.paidThrough,
            ]),
          ]
        )
      await bindIdentities(tx, claims)
      const key = JSON.stringify(['rehearsal', accountId, e.revision])
      const prior = await tx.get<{ digest: string }>(key)
      if (!prior) await tx.put(key, { digest, comparison })
      else if (prior.digest !== digest) throw new Error('conflict')
    })
  } catch {
    // Unavailable storage and global unique-key collisions both stop the pilot.
    return hold('ledger')
  }
  return compareMigration(setting, e, Date.now())
}
