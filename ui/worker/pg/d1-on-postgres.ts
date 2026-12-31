// Test setup for the "worker-pg" project (vite.config.ts): every test that
// asks Miniflare for a D1 database gets PlanetScale's engine instead, a
// PGlite Postgres with the console schema and row-level security. So the
// same tests prove the console's SQL on both engines (#1909).
//
// - The D1 migrations a test runs are skipped: schema.ts made the tables.
// - consoleData() (data.ts) on such a database gives the system login for
//   system() and the app login, scoped by row-level security, for
//   forAccount(), as production will.
// - A test that passes the database to a function directly gets the
//   system login (the runner, webhooks and staff code).
// Tests that run the bundled Worker inside Miniflare cannot reach PGlite;
// vite.config.ts leaves them out, and statements.test.ts checks their SQL.
import { Miniflare } from 'miniflare'
import { vi } from 'vitest'
import { parseClaws } from '../claws'
import { pgData, pgDatabase, type ConsoleDb, type Statement } from '../db'
import { testPools, type TestPools } from './test-pool'

// Migration statements: DDL, and the copies a migration makes into a new
// table before it renames it (0010 to 0016).
const MIGRATION =
  /^\s*(CREATE|ALTER|DROP)\b|^\s*INSERT INTO backup_requests_\w+/i

const pools = new WeakMap<object, TestPools>()

const nothing: Statement = {
  bind: () => nothing,
  first: async () => null,
  all: async () => ({ success: true, meta: { changes: 0 }, results: [] }),
  run: async () => ({ success: true, meta: { changes: 0 } }),
}

function shim(p: TestPools) {
  const system = pgDatabase(p.system, { role: 'system' })
  const db = {
    prepare: (sql: string) =>
      MIGRATION.test(sql) ? nothing : system.prepare(sql),
    batch: (statements: Statement[]) => {
      const real = statements.filter((s) => s !== nothing)
      return real.length ? system.batch(real) : Promise.resolve([])
    },
    // Tests that run a whole migration file with exec().
    exec: async () => ({ count: 0, duration: 0 }),
    resetTestData: () => p.reset(),
    // Explicit DDL for fixtures that exercise a previous schema version.
    alterTestSchema: (sql: string) => p.pg.exec(sql),
  } satisfies ConsoleDb & {
    exec(): Promise<unknown>
    resetTestData(): Promise<void>
    alterTestSchema(sql: string): Promise<unknown>
  }
  pools.set(db, p)
  return db
}

Miniflare.prototype.getD1Database = async function () {
  return shim(await testPools()) as never
}

vi.mock(import('../data'), async (load) => {
  const real = await load()
  return {
    ...real,
    consoleData: (env) => {
      const p = env.CHECKOUT_DB && pools.get(env.CHECKOUT_DB)
      if (!p) return real.consoleData(env)
      return pgData(p, async (account) =>
        parseClaws((await env.CLAWS?.get('claws')) ?? null)
          .filter((r) => r.account === account)
          .map((r) => r.name)
      )
    },
  }
})
