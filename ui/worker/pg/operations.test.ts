import { it, expect } from 'vitest'
import { pgDatabase } from '../db'
import { gatewayTransaction, publicationOperations } from './operations'
import { testPools } from './test-pool'

it('isolates the private operation stores and rolls back a mixed-account reservation', async () => {
  const pools = await testPools()
  try {
    const accountId = 'c00001',
      actorId = 'user-a'
    const app = pgDatabase(pools.app, {
      role: 'app',
      account: accountId,
      boxes: ['b00001'],
    })
    for (const table of [
      'gateway_hosts',
      'gateway_agents',
      'gateway_machines',
      'gateway_operations',
      'signal_streams',
      'signal_receipts',
      'customize_operations',
      'customize_versions',
      'billing_records',
      'billing_heads',
      'billing_usage',
      'notice_delivery',
      'support_read_positions',
      'support_files',
    ]) {
      await expect(app.prepare('SELECT * FROM ' + table).all()).rejects.toThrow(
        /permission denied/
      )
    }
    const system = pgDatabase(pools.system, { role: 'system' })
    await system
      .prepare('INSERT INTO billing_heads VALUES (?,?)')
      .bind(accountId, 'r1')
      .run()
    await system
      .prepare('INSERT INTO billing_heads VALUES (?,?)')
      .bind('c00002', 'r2')
      .run()
    const event = system.prepare('INSERT INTO billing_records VALUES (?,?,?)')
    await event.bind(accountId, 'one-event', '{}').run()
    await expect(event.bind('c00002', 'one-event', '{}').run()).rejects.toThrow(
      /unique/
    )
    await system
      .prepare(
        `INSERT INTO billing_usage VALUES
    ('c00001','e1','2026-12-01','tokens',10,1,0),
    ('c00002','e2','2026-12-01','tokens',20,1,0)`
      )
      .run()
    expect(
      (
        await app
          .prepare('SELECT SUM(amount_minor) AS amount FROM billing_usage')
          .all()
      ).results
    ).toEqual([{ amount: 10 }])
    await expect(
      app.prepare('SELECT event_id FROM billing_usage').all()
    ).rejects.toThrow(/permission denied/)
    await expect(
      app.prepare('UPDATE billing_usage SET amount_minor=0').run()
    ).rejects.toThrow(/permission denied/)
    const preference =
      "INSERT INTO notice_preferences VALUES (?,?, 'billing','email',1,'r1')"
    await system.prepare(preference).bind('c00002', actorId).run()
    await expect(
      app.prepare(preference).bind('c00002', 'user-b').run()
    ).rejects.toThrow(/row-level security/)
    await app.prepare(preference).bind(accountId, actorId).run()
    expect(
      (await app.prepare('SELECT account_id FROM notice_preferences').all())
        .results
    ).toEqual([{ account_id: accountId }])
    expect(
      (await app.prepare('UPDATE notice_preferences SET enabled=0').run()).meta
        .changes
    ).toBe(1)
    const tx = gatewayTransaction(pools.system, accountId)
    const job = JSON.stringify(['job', accountId, 'one'])
    await expect(
      tx(async (records) => {
        await records.put(job, { state: 'accepted' })
        await records.get('["job","c00002","one"]')
      })
    ).rejects.toThrow('denied')
    expect(await tx((records) => records.get(job))).toBeUndefined()
    await tx((records) => records.put(job, { state: 'accepted' }))
    expect(await tx((records) => records.get(job))).toEqual({
      state: 'accepted',
    })
    const agent = {
      computerId: 'b00001',
      gatewayId: 'gw-a',
      generation: 1,
      agentId: 'a2',
      upstreamAgentId: 'writer',
    }
    let active = true
    const store = publicationOperations(
      pools.system,
      { accountId, actorId, agent },
      async () => active
    )
    const key = [accountId, actorId, 'op1'] as const
    await expect(
      store.reserve(key, { ...agent, upstreamAgentId: 'main' }, 'draft')
    ).rejects.toThrow('denied')
    expect(await store.reserve(key, agent, 'draft')).toBe(true)
    expect(
      await store.reserve([accountId, actorId, 'op2'], agent, 'draft')
    ).toBe(false)
    expect(await store.compareAndSet(key, 'changed', 'queued', 'claimed')).toBe(
      false
    )
    expect(await store.compareAndSet(key, 'draft', 'queued', 'claimed')).toBe(
      true
    )
    expect(await store.compareAndSet(key, 'draft', 'queued', 'claimed')).toBe(
      false
    )
    await expect(store.read([accountId, 'user-b', 'op1'])).rejects.toThrow(
      'denied'
    )
    active = false
    await expect(
      store.compareAndSet(key, 'draft', 'claimed', 'dispatched')
    ).rejects.toThrow('denied')
    active = true
    expect(
      await store.compareAndSet(key, 'draft', 'claimed', 'dispatched')
    ).toBe(true)
    expect(
      await store.compareAndSet(
        key,
        'draft',
        'dispatched',
        'applied',
        'receipt'
      )
    ).toBe(true)
    expect((await store.read(key))?.receipt).toBe('receipt')
    const pending = [accountId, actorId, 'expired'] as const
    expect(await store.reserve(pending, agent, 'draft')).toBe(true)
    active = false
    const service = publicationOperations(
      pools.system,
      { accountId, actorId, agent },
      async () => false,
      async (change) =>
        change.key[2] === 'expired' && change.payload === 'draft'
    )
    await expect(
      store.compareAndSet(pending, 'draft', 'queued', 'cancelled')
    ).rejects.toThrow('denied')
    await expect(service.read(pending)).rejects.toThrow('denied')
    await expect(
      service.compareAndSet(pending, 'draft', 'queued', 'claimed')
    ).rejects.toThrow('denied')
    await expect(
      service.compareAndSet(pending, 'other', 'queued', 'cancelled')
    ).rejects.toThrow('denied')
    expect(
      await service.compareAndSet(pending, 'draft', 'queued', 'cancelled')
    ).toBe(true)
    active = true
    expect(
      await store.reserve([accountId, actorId, 'replacement'], agent, 'new')
    ).toBe(true)
  } finally {
    await pools.pg.close()
  }
}, 60000)
