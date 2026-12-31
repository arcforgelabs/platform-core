import { it, expect } from 'vitest'
import { pgDatabase } from '../db'
import { testPools } from '../pg/test-pool'

it('keeps the proposed 0047/23 tables private and version history immutable', async () => {
  const pools = await testPools()
  try {
    const system = pgDatabase(pools.system, { role: 'system' })
    const app = pgDatabase(pools.app, {
      role: 'app',
      account: 'c00001',
      boxes: ['b00001'],
    })
    await system
      .prepare(
        "INSERT INTO customize_versions VALUES ('c00001','actor','b00001','gw',1,'a','writer','template','draft',1,'r4','digest','{}',1)"
      )
      .run()
    await system
      .prepare(
        "INSERT INTO customize_operations VALUES ('c00001','actor','op','b00001','gw',1,'a','writer','payload','queued',NULL)"
      )
      .run()
    await expect(
      app.prepare('SELECT * FROM customize_versions').all()
    ).rejects.toThrow(/permission denied/)
    await expect(
      app.prepare('SELECT * FROM customize_operations').all()
    ).rejects.toThrow(/permission denied/)
    await expect(
      system.prepare("UPDATE customize_versions SET content = 'changed'").run()
    ).rejects.toThrow(/permission denied/)
    await expect(
      system
        .prepare("UPDATE customize_operations SET payload = 'changed'")
        .run()
    ).rejects.toThrow(/permission denied/)
    expect(
      (
        await system
          .prepare(
            "UPDATE customize_operations SET stage = 'claimed' WHERE operation_id = 'op'"
          )
          .run()
      ).meta.changes
    ).toBe(1)
  } finally {
    await pools.pg.close()
  }
}, 60000)
