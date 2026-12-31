// Row-level security proof for the console database (#1909): account A
// cannot read or change account B's rows, even with a query that forgets
// its account filter, and neither login reads anything by itself.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { pgDatabase, type ConsoleDb } from '../db'
import { installation } from '../installation'
import { testPools, type TestPools } from './test-pool'

let pools: TestPools
let system: ConsoleDb
let a: ConsoleDb
let b: ConsoleDb

const audit = `INSERT INTO account_audit (account_id, actor_uid, action, target, at) VALUES (?, 'u', 'x', ?, ?)`

beforeAll(async () => {
  pools = await testPools()
  system = pgDatabase(pools.system, { role: 'system' })
  a = pgDatabase(pools.app, {
    role: 'app',
    account: 'cacct0',
    boxes: ['ba0001'],
  })
  b = pgDatabase(pools.app, {
    role: 'app',
    account: 'cacct1',
    boxes: ['bb0001'],
  })
}, 60000)

beforeEach(async () => {
  await pools.reset()
  const order = system.prepare(
    `INSERT INTO checkout_orders (id, capability_hash, sku, price_id, created_at, origin, account_id)
     VALUES (?, 'h', 'personal', 'price_1', 1, 'https://o', ?)`
  )
  const runner = system.prepare(
    `INSERT INTO runner_orders (order_id, state, stage, box_id, updated_at) VALUES (?, 'built', 9, ?, 1)`
  )
  await system.batch([
    order.bind('order-a', 'cacct0'),
    order.bind('order-b', 'cacct1'),
    system.prepare(audit).bind('cacct0', 'ba0001', 1),
    system.prepare(audit).bind('cacct1', 'bb0001', 2),
    runner.bind('order-a', 'ba0001'),
    runner.bind('order-b', 'bb0001'),
    system
      .prepare(
        `INSERT INTO box_backups (box_id, state, points, reported_at) VALUES (?, 'on', '[]', 1), (?, 'on', '[]', 1)`
      )
      .bind('ba0001', 'bb0001'),
  ])
})

const backup = (box: string) =>
  `INSERT INTO backup_requests (id, account_id, box_id, kind, requested_by, requested_at, updated_at)
   VALUES ('r-${box}', 'cacct0', '${box}', 'delete', 'u', 1, 1)`

describe('row-level security', () => {
  it('limits Reef permission to its account and box and keeps jobs private', async () => {
    const reef = pgDatabase(pools.app, {
      role: 'app',
      account: installation.diagnosticsBox,
      boxes: [installation.diagnosticsBox],
    })
    const unassigned = pgDatabase(pools.app, {
      role: 'app',
      account: installation.diagnosticsBox,
      boxes: [],
    })
    const insert = `INSERT INTO rpc_grants (account_id, box_id, id, action, approved_by, starts_ms, ends_ms)
      VALUES ('${installation.diagnosticsBox}', '${installation.diagnosticsBox}', 'grant', 'support.channels.status', 'owner', 1, 2)`
    await expect(a.prepare(insert).run()).rejects.toThrow(/row-level security/)
    await reef.prepare(insert).run()
    for (const other of [a, unassigned]) {
      expect(
        (await other.prepare('SELECT id FROM rpc_grants').all()).results
      ).toEqual([])
      expect(
        (await other.prepare('UPDATE rpc_grants SET ended_ms=2').run()).meta
          .changes
      ).toBe(0)
    }
    for (const table of ['rpc_jobs', 'rpc_events']) {
      await expect(
        reef.prepare(`SELECT * FROM ${table}`).all()
      ).rejects.toThrow(/permission denied/)
    }
  })

  it('shows an account only its own rows when the query has no filter', async () => {
    expect(
      (await a.prepare('SELECT account_id FROM account_audit').all()).results
    ).toEqual([{ account_id: 'cacct0' }])
    expect(
      (await b.prepare('SELECT id FROM checkout_orders').all()).results
    ).toEqual([{ id: 'order-b' }])
  })

  it('filters child rows by their parent and box rows by the account boxes', async () => {
    expect(
      (await a.prepare('SELECT order_id FROM runner_orders').all()).results
    ).toEqual([{ order_id: 'order-a' }])
    expect(
      (await b.prepare('SELECT box_id FROM box_backups').all()).results
    ).toEqual([{ box_id: 'bb0001' }])
  })

  it('cannot change another account row', async () => {
    const update = await a
      .prepare("UPDATE box_backups SET state = 'off' WHERE box_id = ?")
      .bind('bb0001')
      .run()
    expect(update.meta.changes).toBe(0)
    expect(
      await system
        .prepare("SELECT state FROM box_backups WHERE box_id = 'bb0001'")
        .first('state')
    ).toBe('on')
  })

  it('cannot write a row for another account', async () => {
    await expect(a.prepare(audit).bind('cacct1', 't', 3).run()).rejects.toThrow(
      /row-level security/
    )
  })

  it('cannot name another account box in its own account row', async () => {
    await a.prepare(backup('ba0001')).run()
    await expect(a.prepare(backup('bb0001')).run()).rejects.toThrow(
      /row-level security/
    )
    await expect(
      a
        .prepare(
          `INSERT INTO support_tickets (id, account_id, origin_box, title, opened_by, opened_name, source, created_at, updated_at)
           VALUES ('t1', 'cacct0', 'bb0001', 'x', 'u', 'U', 'console', 1, 1)`
        )
        .run()
    ).rejects.toThrow(/row-level security/)
  })

  it('never lets an account page change the activity log or billing rows', async () => {
    await expect(a.prepare('DELETE FROM account_audit').run()).rejects.toThrow(
      /permission denied/
    )
    await expect(
      a.prepare("UPDATE account_audit SET action = 'y'").run()
    ).rejects.toThrow(/permission denied/)
    await expect(
      a.prepare('DELETE FROM checkout_orders').run()
    ).rejects.toThrow(/permission denied/)
    await expect(
      a.prepare('UPDATE credit_usage SET cents = 0').run()
    ).rejects.toThrow(/permission denied/)
    await expect(
      a.prepare("UPDATE runner_orders SET state = 'x'").run()
    ).rejects.toThrow(/permission denied/)
  })

  it('keeps no account or role between transactions on the same connection', async () => {
    await a.prepare('SELECT 1').run()
    const after = await pools.app.transaction((q) =>
      q(
        "SELECT current_setting('app.account_id', true) AS a, current_user AS u",
        []
      )
    )
    expect(after.rows).toEqual([{ a: '', u: 'console_app_login_a' }])
  })

  it('gives each login alone no table rights', async () => {
    for (const pool of [pools.app, pools.system])
      await expect(
        pool.transaction((q) => q('SELECT * FROM console.account_audit', []))
      ).rejects.toThrow(/permission denied/)
  })

  it('never lets the app login become the system role', async () => {
    await expect(
      pools.app.transaction((q) =>
        q("SELECT set_config('role', 'console_system', true)", [])
      )
    ).rejects.toThrow(/permission denied/)
  })

  it('hides runner_halt from accounts', async () => {
    await system
      .prepare("INSERT INTO runner_halt (id, tag, at) VALUES (1, 'manual', 1)")
      .run()
    // No right at all: an account page cannot even ask.
    await expect(
      a.prepare('SELECT COUNT(*) AS n FROM runner_halt').first('n')
    ).rejects.toThrow(/permission denied/)
  })

  it('keeps a checkout request immutable', async () => {
    await expect(
      system
        .prepare(
          "UPDATE checkout_orders SET request_id = 'r2' WHERE id = 'order-a'"
        )
        .run()
    ).rejects.toThrow(/immutable/)
  })

  it('runs a batch in one transaction', async () => {
    await expect(
      system.batch([
        system.prepare(audit).bind('cacct0', 'y', 4),
        system
          .prepare('INSERT INTO runner_halt (id, tag, at) VALUES (2, ?, 1)')
          .bind('manual'),
      ])
    ).rejects.toThrow()
    expect(
      await system
        .prepare('SELECT COUNT(*) AS n FROM account_audit WHERE at = 4')
        .first('n')
    ).toBe(0)
  })
})
