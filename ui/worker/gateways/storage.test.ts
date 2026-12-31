import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { gatewayRecords } from './storage'

it('isolates order recovery and rejects foreign, stale and duplicate claims', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8'))
    const records = (account: string) =>
      gatewayRecords(account, {
        read: async (sql, args) =>
          db.prepare(sql).get(...args) as { payload: string } | null,
        write: async (sql, args) => {
          db.prepare(sql).run(...args)
        },
      })
    const key = JSON.stringify(['job', 'a', 'order'])
    await records('a').put(key, { id: 'job1' })
    expect(await records('a').get(key)).toEqual({ id: 'job1' })
    await expect(records('b').get(key)).rejects.toThrow('denied')
    await expect(records('b').put(key, {})).rejects.toThrow('denied')
    db.exec("INSERT INTO gateway_hosts VALUES ('a','box','g',2,'r',1)")
    db.exec("INSERT INTO gateway_agents VALUES ('a','box','g',2,'a1','writer')")
    expect(() =>
      db.exec(
        "INSERT INTO gateway_agents VALUES ('a','box','g',2,'a2','writer')"
      )
    ).toThrow(/UNIQUE/)
    for (const account of ['b', 'a']) {
      const generation = account === 'b' ? 2 : 1
      expect(() =>
        db
          .prepare(
            "INSERT INTO gateway_machines VALUES (?,'box','g',?,'machine','node')"
          )
          .run(account, generation)
      ).toThrow(/FOREIGN KEY/)
    }
  } finally {
    db.close()
  }
})
