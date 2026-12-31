// Every D1 migration has its Postgres migration, and every console table
// keeps row-level security (pg/migrations.ts, schema.ts).
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { migrations } from './migrations'
import { testPools, type TestPools } from './test-pool'

it('carries every D1 migration over, once, in order', () => {
  const d1 = readdirSync(path.join(import.meta.dirname, '../migrations'))
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.slice(0, 4))
    .sort()
  const carried = migrations.flatMap((m) => m.d1)
  expect([...carried].sort()).toEqual(d1)
  expect(new Set(carried).size).toBe(carried.length)
  expect(migrations.map((m) => m.version)).toEqual(
    migrations.map((_, i) => i + 1)
  )
})

let pools: TestPools
beforeAll(async () => {
  pools = await testPools()
}, 60000)
afterAll(async () => {
  await pools?.pg.close()
})

it('forces row-level security on every console table', async () => {
  const { rows } = await pools.pg.query<{
    t: string
    rls: boolean
    forced: boolean
    system: boolean
    app_policy: boolean
    app_right: boolean
  }>(`
    SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
           EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'console'
                    AND p.tablename = c.relname AND p.policyname = 'system_all') AS system,
           EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'console'
                    AND p.tablename = c.relname AND 'console_app' = ANY (p.roles)) AS app_policy,
           has_table_privilege('console_app', c.oid, 'SELECT, INSERT, UPDATE, DELETE') AS app_right
      FROM pg_class c
     WHERE c.relnamespace = 'console'::regnamespace AND c.relkind IN ('r', 'p')`)
  expect(rows.length).toBeGreaterThan(20)
  for (const r of rows) {
    expect({
      table: r.t,
      rls: r.rls,
      forced: r.forced,
      system: r.system,
    }).toEqual({ table: r.t, rls: true, forced: true, system: true })
    // An account page has a right on a table only where a rule limits it
    // to the account.
    if (r.app_right)
      expect({ table: r.t, app_policy: r.app_policy }).toEqual({
        table: r.t,
        app_policy: true,
      })
  }
  // No login and no scope role owns a table or bypasses row-level security.
  const owners = await pools.pg.query<{ r: string }>(`
    SELECT DISTINCT pg_get_userbyid(relowner) AS r FROM pg_class
     WHERE relnamespace = 'console'::regnamespace AND relkind = 'r'`)
  expect(owners.rows).toEqual([{ r: 'console_owner' }])
  const bypass = await pools.pg.query<{ r: string }>(
    "SELECT rolname AS r FROM pg_roles WHERE rolname LIKE 'console_%' AND (rolbypassrls OR rolsuper)"
  )
  expect(bypass.rows).toEqual([])
})
