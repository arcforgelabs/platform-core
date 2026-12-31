// The two system-scope reads on a person's own path (#1909 review L2): on
// Postgres they see every row, so their own filters must keep a second
// account's rows out. Real queries, real Postgres (PGlite).
import { beforeAll, expect, it } from 'vitest'
import { withAppearances } from '../agent-appearance'
import { pgDatabase, type ConsoleDb } from '../db'
import { claimAdoptedOrders } from '../routes/adoptions'
import { testPools } from './test-pool'

let system: ConsoleDb
beforeAll(async () => {
  system = pgDatabase((await testPools()).system, { role: 'system' })
  const order = system.prepare(
    `INSERT INTO checkout_orders (id, capability_hash, sku, price_id, created_at, origin, account_id)
     VALUES (?, 'h', 'team', 'price_1', 1, 'staff-adoption', ?)`
  )
  await system.batch([
    order.bind('order-a', 'cacct0'),
    order.bind('order-b', 'cacct1'),
    system
      .prepare(
        `INSERT INTO agent_appearance (box_id, account_id, palette, mascot, label) VALUES (?, ?, 'red', 'm1', ?)`
      )
      .bind('bb0001', 'cacct1', 'Secret name'),
  ])
}, 60000)

it('names an Owner as buyer of their own account orders only', async () => {
  await claimAdoptedOrders(system, 'u-a', [
    { id: 'cacct0', role: 'owner' },
    { id: 'cacct1', role: 'member' },
  ])
  const rows = await system
    .prepare('SELECT id, created_by FROM checkout_orders ORDER BY id')
    .all<{ id: string; created_by: string | null }>()
  expect(rows.results).toEqual([
    { id: 'order-a', created_by: 'u-a' },
    { id: 'order-b', created_by: null },
  ])
})

it('gives a person the looks of their own boxes only', async () => {
  const claws = await withAppearances(
    system,
    [{ name: 'ba0001', label: 'Reef', url: 'https://ba0001.example' }],
    [{ name: 'ba0001', account: 'cacct0', label: 'Reef', hostname: 'h' }]
  )
  expect(claws.map((c) => c.name)).toEqual(['ba0001'])
  expect(JSON.stringify(claws)).not.toContain('Secret name')
  // The other account's row is unchanged, and the new one is in cacct0.
  const rows = await system
    .prepare(
      'SELECT box_id, account_id, label FROM agent_appearance ORDER BY box_id'
    )
    .all()
  expect(rows.results).toEqual([
    { box_id: 'ba0001', account_id: 'cacct0', label: null },
    { box_id: 'bb0001', account_id: 'cacct1', label: 'Secret name' },
  ])
})
