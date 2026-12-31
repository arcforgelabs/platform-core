import { describe, expect, it } from 'vitest'
import { audit } from './audit'
import { d1Data } from './db'

const identity = { email: 'a@example.test', name: 'A', uid: 'u1', orgs: [] }

describe('audit', () => {
  it('writes one row with the actor and the target', async () => {
    const rows: unknown[][] = []
    const db = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          run: async () => void rows.push([sql, ...args]),
        }),
      }),
    } as unknown as D1Database
    await audit(
      { data: d1Data(db), identity },
      'cabcde',
      'member.invite',
      'b@example.test'
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].slice(1, 5)).toEqual([
      'cabcde',
      'u1',
      'member.invite',
      'b@example.test',
    ])
  })

  it('does nothing when no database is bound', async () => {
    await expect(
      audit({ identity }, 'cabcde', 'x', 'y')
    ).resolves.toBeUndefined()
  })
})
