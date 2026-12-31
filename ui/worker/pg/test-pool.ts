// Pools for tests: PGlite, a real Postgres in WebAssembly, with the console
// roles, schema and row-level security from roles.ts and schema.ts. Each
// transaction runs as its login (console_app_login_a or console_system_login_a),
// as the Worker does through its two Hyperdrive configs.
import { PGlite } from '@electric-sql/pglite'
import type { Pool, Query } from '../db'
import { LOGINS, setup, type AdminPool, type Passwords } from './setup'

export type TestPools = {
  pg: PGlite
  app: Pool
  system: Pool
  // The PlanetScale default role's stand-in (PGlite's superuser).
  admin: AdminPool
  reset(): Promise<void>
}

export async function testPools(dataDir?: string): Promise<TestPools> {
  const pg = new PGlite({ dataDir, parsers: { 20: Number, 1700: Number } })
  const admin: AdminPool = {
    transaction: (fn) =>
      pg.transaction((tx) =>
        fn({
          query: async (text, params) => {
            const r = await tx.query<Record<string, unknown>>(text, params)
            return { rows: r.rows, count: r.affectedRows ?? 0 }
          },
          exec: async (text) => {
            await tx.exec(text)
          },
        })
      ),
  }
  // As the live database is made: the runner API's pg/setup.
  await setup(
    admin,
    Object.fromEntries(LOGINS.map((l) => [l, 'a'.repeat(48)])) as Passwords
  )
  await pg.exec('RESET ALL')
  const as = (login: string): Pool => ({
    async transaction<T>(fn: (query: Query) => Promise<T>): Promise<T> {
      try {
        return await pg.transaction(async (tx) => {
          await tx.exec(`SET LOCAL SESSION AUTHORIZATION ${login}`)
          return fn(async (text, params) => {
            const r = await tx.query<Record<string, unknown>>(text, params)
            return { rows: r.rows, count: r.affectedRows ?? 0 }
          })
        })
      } finally {
        // PGlite keeps the session user after COMMIT; Postgres does not.
        await pg.exec('SET SESSION AUTHORIZATION postgres')
      }
    },
  })
  return {
    pg,
    admin,
    app: as('console_app_login_a'),
    system: as('console_system_login_a'),
    async reset() {
      await pg.exec(`DO $$ DECLARE t text; BEGIN
          FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'console' LOOP
            EXECUTE format('TRUNCATE console.%I RESTART IDENTITY CASCADE', t);
          END LOOP; END $$;`)
    },
  }
}
