// The Postgres schema must keep every D1 table and column (#1909). A new D1
// migration without the same change in schema.ts fails here.
import { afterAll, expect, it } from 'vitest'
import { migratedD1 } from './d1-migrated'
import { testPools } from './test-pool'

let dispose: (() => Promise<void>) | undefined
afterAll(async () => {
  await dispose?.()
})

it('has the same tables and columns as the D1 migrations', async () => {
  const made = await migratedD1('parity')
  dispose = made.dispose
  const d1 = made.d1
  const tables = (
    await d1
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name"
      )
      .all<{ name: string }>()
  ).results.map((r) => r.name)
  const d1Columns: Record<string, string[]> = {}
  for (const t of tables)
    d1Columns[t] = (
      await d1.prepare(`PRAGMA table_info(${t})`).all<{ name: string }>()
    ).results
      .map((c) => c.name)
      .sort()

  const pool = await testPools()
  const pgRows = (
    await pool.pg.query<{ table_name: string; column_name: string }>(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'console'"
    )
  ).rows
  const pgColumns: Record<string, string[]> = {}
  for (const r of pgRows) (pgColumns[r.table_name] ??= []).push(r.column_name)
  for (const t of Object.keys(pgColumns)) pgColumns[t].sort()
  expect(pgColumns).toEqual(d1Columns)
}, 60000)
