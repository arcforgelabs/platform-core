// Set-up and copy for the move from D1 to PlanetScale Postgres (#1909,
// docs/plans/planetscale-postgres.md). The runner API calls these while
// tofu/console has console_pg_setup on: CONSOLE_PG_ADMIN is a Hyperdrive
// config with Cloudflare-managed PlanetScale credentials, and the two login
// passwords are Worker secrets. No person and no gateway file sees one.
//
//   setup  roles.ts, then each Postgres migration (pg/migrations.ts) not
//          yet in console_meta.schema_version, then the four login
//          passwords. It can run again.
//   copy   D1 to Postgres. Without "write" it only counts and compares.
//          With "write" it replaces every Postgres row with D1's, in one
//          transaction, then sets the identity sequences past the highest
//          copied id. A write needs the console's write freeze (no D1 row
//          changes while it reads), and it rolls back unless every table
//          matches. It never overwrites a newer Postgres row: it refuses
//          while the Worker is on Postgres, and it refuses when Postgres no
//          longer holds exactly what the last copy wrote (its stamp, a
//          comment on the console schema), as after a cutover and rollback.
//          It refuses a D1 table that Postgres does not have.
//   copyBack  Postgres to D1, for a rollback after the cutover: only while
//          the Worker is on Postgres and frozen. It replaces every D1 row
//          in one D1 batch, compares, and stamps Postgres, so a later
//          forward copy is allowed again.
//
// Answers hold names, counts and match flags only, never a row.
import type { ConsoleDb, Query, Row } from '../db'
import { migrations } from './migrations'
import roles from './roles'

// A transaction as the PlanetScale default role. exec runs a file of
// statements; query runs one with parameters.
export interface AdminPool {
  transaction<T>(
    fn: (tx: { query: Query; exec(sql: string): Promise<void> }) => Promise<T>
  ): Promise<T>
}

// One password per login: scope and slot (tofu/console console_pg_slot).
export const LOGINS = ['app_a', 'app_b', 'system_a', 'system_b'] as const
export type Passwords = Record<(typeof LOGINS)[number], string>

// tofu random_password: 48 letters and digits. Checked, because ALTER ROLE
// takes no parameter and the value goes into the statement as a literal.
const PASSWORD = /^[A-Za-z0-9]{32,128}$/

const b64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))

async function hmac(key: ArrayBuffer, text: string) {
  const k = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  return crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text))
}

// The SCRAM-SHA-256 verifier Postgres stores for a password (RFC 5802,
// RFC 7677), in Postgres's own form, which Postgres takes as it is.
export async function scram(password: string, iterations = 4096) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  )
  const salted = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    256
  )
  const stored = await crypto.subtle.digest(
    'SHA-256',
    await hmac(salted, 'Client Key')
  )
  const server = await hmac(salted, 'Server Key')
  return `SCRAM-SHA-256$${iterations}:${b64(salt)}$${b64(stored)}:${b64(server)}`
}

export async function setup(admin: AdminPool, passwords: Passwords) {
  if (!LOGINS.every((l) => PASSWORD.test(passwords[l] ?? '')))
    throw new Error(
      'login passwords are missing or not 32 to 128 letters and digits'
    )
  // First, in its own transaction: it changes the shared database catalog.
  const db = await admin.transaction(async ({ query, exec }) => {
    // The database's PUBLIC temporary-table right, where the setup role
    // owns the database (roles.ts takes the public schema's). Never on
    // template1, which every new database copies (PGlite runs in it).
    const [db] = (
      await query(
        `SELECT quote_ident(datname) AS name,
                pg_has_role(current_user, datdba, 'USAGE') AND datname <> 'template1' AS owner
           FROM pg_database WHERE datname = current_database()`,
        []
      )
    ).rows as { name: string; owner: boolean }[]
    if (db.owner)
      await exec(`REVOKE TEMPORARY ON DATABASE ${db.name} FROM PUBLIC`)
    return db
  })
  const result = await admin.transaction(async ({ query, exec }) => {
    await exec(roles)
    await exec(`CREATE TABLE IF NOT EXISTS console_meta.schema_version (
                  version integer PRIMARY KEY,
                  applied_at bigint NOT NULL)`)
    const done = new Set(
      (
        await query('SELECT version FROM console_meta.schema_version', [])
      ).rows.map((r) => Number(r.version))
    )
    const applied: number[] = []
    for (const m of migrations) {
      if (done.has(m.version)) continue
      // As the owner, for this transaction only: an error leaves no role
      // or search_path behind on the connection.
      await query(
        `SELECT set_config('role', 'console_owner', true), set_config('search_path', 'console', true)`,
        []
      )
      await exec(m.sql)
      await exec('RESET ROLE; RESET search_path')
      await query(
        `INSERT INTO console_meta.schema_version (version, applied_at) VALUES ($1, $2)`,
        [m.version, Date.now()]
      )
      applied.push(m.version)
    }
    // Only a SCRAM verifier reaches Postgres, never the password: a
    // statement in a server log or in statement stats shows no secret.
    for (const l of LOGINS) {
      const verifier = await scram(passwords[l])
      await exec(
        `ALTER ROLE console_${l.replace('_', '_login_')} PASSWORD '${verifier}'`
      )
    }
    return {
      roles: 'ok',
      schema: applied.length ? 'migrated' : 'present',
      version: migrations[migrations.length - 1].version,
      applied,
      passwords: 'set',
    }
  })
  // The system scope alone may make temporary tables: the nightly copy's
  // restore test loads into them (pg/backup.ts restoreTest). An account
  // login is never a member of console_system.
  if (db.owner)
    await admin.transaction(async ({ exec }) => {
      await exec(`GRANT TEMPORARY ON DATABASE ${db.name} TO console_system`)
    })
  return { ...result, open: await stillOpen(admin) }
}

// What a login could still do outside console (roles.ts and setup take
// these PUBLIC rights away where the setup role owns the schema or the
// database).
async function stillOpen(admin: AdminPool) {
  return admin.transaction(async ({ query }) => {
    const [r] = (
      await query(
        `SELECT has_schema_privilege('console_app_login_a', 'public', 'CREATE') AS public_create,
                has_database_privilege('console_app_login_a', current_database(), 'TEMPORARY') AS temp`,
        []
      )
    ).rows
    return { public_create: Boolean(r.public_create), temp: Boolean(r.temp) }
  })
}

export type TableReport = {
  table: string
  d1: number
  postgres: number
  match: boolean
}

// The console tables, parents before children (foreign keys).
export async function tables(query: Query): Promise<string[]> {
  const names = (
    await query(
      `SELECT tablename AS t FROM pg_tables WHERE schemaname = 'console' ORDER BY 1`,
      []
    )
  ).rows.map((r) => r.t as string)
  const links = (
    await query(
      `SELECT c.relname AS child, p.relname AS parent
         FROM pg_constraint k
         JOIN pg_class c ON c.oid = k.conrelid
         JOIN pg_class p ON p.oid = k.confrelid
        WHERE k.contype = 'f' AND k.connamespace = 'console'::regnamespace`,
      []
    )
  ).rows as { child: string; parent: string }[]
  const order: string[] = []
  const visit = (t: string, path: string[] = []) => {
    if (order.includes(t)) return
    if (path.includes(t)) throw new Error('foreign key loop')
    for (const l of links)
      if (l.child === t && l.parent !== t) visit(l.parent, [...path, t])
    order.push(t)
  }
  names.forEach((t) => visit(t))
  return order
}

export const NAME = /^[a-z_][a-z0-9_]*$/

// The same rows give the same value on both engines: columns by name,
// rows sorted, numbers as numbers, NULL as null.
export async function checksum(rows: Row[]): Promise<string> {
  const lines = rows
    .map((r) =>
      JSON.stringify(
        Object.keys(r)
          .sort()
          .map((k) => [k, r[k] ?? null])
      )
    )
    .sort()
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(lines.join('\n'))
  )
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

async function pgRows(query: Query, table: string): Promise<Row[]> {
  return (await query(`SELECT * FROM console.${table}`, [])).rows
}

export class CopyRefused extends Error {}

// A write that did not match: it is rolled back, and this carries the report.
class Mismatch extends Error {
  constructor(readonly report: TableReport[]) {
    super('copy did not match')
  }
}

// Rows per INSERT: one JSON parameter each, so only size limits a part.
const PART = 500

// The last copy's stamp: a hash of every table's checksum.
const STAMP = /^copy:[0-9a-f]{64}$/

async function sha256(text: string) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text)
  )
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

const stampOf = async (sums: string[]) =>
  'copy:' + (await sha256(sums.join('\n')))

async function stampNow(query: Query) {
  return String(
    (
      await query(
        `SELECT coalesce(obj_description('console'::regnamespace, 'pg_namespace'), '') AS c`,
        []
      )
    ).rows[0].c
  )
}

export async function stamp(query: Query, sums: string[]) {
  const value = await stampOf(sums)
  if (!STAMP.test(value)) throw new Error('bad stamp')
  await query(`COMMENT ON SCHEMA console IS '${value}'`, [])
}

// D1's own tables are not console data.
const D1_OWN = /^(d1_migrations$|_cf_|sqlite_)/

// Every D1 table must have a Postgres table, or its rows would be lost.
async function sameTables(d1: ConsoleDb, order: string[]) {
  const names = (
    await d1
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all<{ name: string }>()
  ).results
    .map((r) => r.name)
    .filter((n) => !D1_OWN.test(n))
  const missing = names.filter((n) => !order.includes(n))
  if (missing.length)
    throw new CopyRefused(
      `D1 has tables Postgres lacks (a Postgres migration is missing): ${missing
        .map((n) => (NAME.test(n) ? n : '?'))
        .join(', ')}`
    )
}

// Rows into empty console tables, parents first, then each identity column
// past the highest id. The copy and a restore (pg/backup.ts) share it.
export async function load(
  query: Query,
  order: string[],
  source: Map<string, Row[]>,
  identities = true,
  // Only these columns, by name (a restore of an older copy): the others
  // take their defaults.
  named?: Map<string, string[]>,
  // The schema to load into: pg_temp for the restore test.
  schema = 'console'
) {
  for (const t of order) {
    const rows = source.get(t) ?? []
    const cols = named?.get(t)
    if (cols && !cols.every((c) => NAME.test(c)))
      throw new Error('bad column name')
    const list = cols ? cols.join(', ') : '*'
    const into = cols ? `${schema}.${t} (${list})` : `${schema}.${t}`
    try {
      for (let i = 0; i < rows.length; i += PART)
        // ::text first: postgres.js would encode a jsonb parameter again.
        await query(
          `INSERT INTO ${into} SELECT ${list} FROM jsonb_populate_recordset(NULL::${schema}.${t}, $1::text::jsonb)`,
          [JSON.stringify(rows.slice(i, i + PART))]
        )
    } catch {
      // The database's message can hold a row value: name the table only.
      throw new CopyRefused(`a row of ${t} did not fit its Postgres table`)
    }
  }
  // An identity column keeps counting from 1 after explicit ids: move
  // it past the highest copied id, or the first new row fails.
  if (!identities) return
  const columns = (
    await query(
      `SELECT table_name AS t, column_name AS c FROM information_schema.columns
          WHERE table_schema = 'console' AND is_identity = 'YES'`,
      []
    )
  ).rows as { t: string; c: string }[]
  for (const { t, c } of columns) {
    if (!NAME.test(t) || !NAME.test(c)) throw new Error('bad column name')
    await query(
      `SELECT setval(pg_get_serial_sequence('console.${t}', '${c}'),
                       coalesce((SELECT max(${c}) FROM ${t}), 0) + 1, false)`,
      []
    )
  }
}

export async function copy(
  admin: AdminPool,
  d1: ConsoleDb,
  options: { write: boolean; onPostgres: boolean; frozen: boolean }
) {
  if (options.write && options.onPostgres)
    throw new CopyRefused(
      'the Worker is on Postgres (CONSOLE_PG bound): copy would overwrite newer rows'
    )
  if (options.write && !options.frozen)
    throw new CopyRefused(
      'copy writes only during the write freeze (tofu/console console_write_freeze)'
    )
  try {
    return await admin.transaction(async ({ query }) => {
      // The owner: TRUNCATE right, and every row (it is in console_system).
      await query(
        `SELECT set_config('role', 'console_owner', true), set_config('search_path', 'console', true)`,
        []
      )
      const order = await tables(query)
      await sameTables(d1, order)
      const source = new Map<string, Row[]>()
      for (const t of order) {
        if (!NAME.test(t)) throw new Error('bad table name')
        source.set(t, (await d1.prepare(`SELECT * FROM ${t}`).all()).results)
      }
      if (options.write) {
        // Postgres must hold nothing, or exactly what the last copy wrote.
        const before: string[] = []
        let held = 0
        for (const t of order) {
          const now = await pgRows(query, t)
          held += now.length
          before.push(await checksum(now))
        }
        if (held > 0 && (await stampNow(query)) !== (await stampOf(before)))
          throw new CopyRefused(
            'Postgres has rows the last copy did not write: copy would overwrite them'
          )
        await query(`TRUNCATE ${order.join(', ')}`, [])
        await load(query, order, source)
      }
      const report: TableReport[] = []
      const after: string[] = []
      for (const t of order) {
        const from = source.get(t)!
        const to = await pgRows(query, t)
        const sum = await checksum(to)
        after.push(sum)
        report.push({
          table: t,
          d1: from.length,
          postgres: to.length,
          match: from.length === to.length && (await checksum(from)) === sum,
        })
      }
      const match = report.every((r) => r.match)
      if (options.write) {
        if (!match) throw new Mismatch(report)
        await stamp(query, after)
      }
      return { written: options.write, match, tables: report }
    })
  } catch (e) {
    if (e instanceof Mismatch)
      return { written: false, match: false, tables: e.report }
    throw e
  }
}

// Rows per D1 INSERT: one JSON parameter each (D1 allows 100 parameters).
const D1_PART = 200

// Postgres back to D1, for a rollback after real writes on Postgres
// (docs/plans/planetscale-postgres.md, Rollback). D1 is not in use then:
// the Worker is on Postgres, and frozen, so neither side changes.
export async function copyBack(
  admin: AdminPool,
  d1: ConsoleDb,
  options: { write: boolean; onPostgres: boolean; frozen: boolean }
) {
  if (options.write && !(options.onPostgres && options.frozen))
    throw new CopyRefused(
      'copy-back writes only while the Worker is on Postgres and frozen (console_pg and console_write_freeze)'
    )
  return admin.transaction(async ({ query }) => {
    await query(
      `SELECT set_config('role', 'console_owner', true), set_config('search_path', 'console', true)`,
      []
    )
    const order = await tables(query)
    await sameTables(d1, order)
    const source = new Map<string, Row[]>()
    for (const t of order) {
      if (!NAME.test(t)) throw new Error('bad table name')
      source.set(t, await pgRows(query, t))
    }
    if (options.write) {
      // One batch: D1 runs it as one transaction, all or nothing. Children
      // go first on delete, parents first on insert (foreign keys).
      const statements = [...order]
        .reverse()
        .map((t) => d1.prepare(`DELETE FROM ${t}`))
      for (const t of order) {
        const rows = source.get(t)!
        if (!rows.length) continue
        const columns = (
          await d1.prepare(`PRAGMA table_info(${t})`).all<{ name: string }>()
        ).results.map((c) => c.name)
        if (!columns.every((c) => NAME.test(c)))
          throw new Error('bad column name')
        const insert = `INSERT INTO ${t} (${columns.join(', ')})
          SELECT ${columns.map((c) => `json_extract(value, '$.${c}')`).join(', ')}
            FROM json_each(?)`
        for (let i = 0; i < rows.length; i += D1_PART)
          statements.push(
            d1.prepare(insert).bind(JSON.stringify(rows.slice(i, i + D1_PART)))
          )
      }
      try {
        await d1.batch(statements)
      } catch {
        // The database's message can hold a row value.
        throw new CopyRefused('a Postgres row did not fit its D1 table')
      }
    }
    const report: TableReport[] = []
    const sums: string[] = []
    for (const t of order) {
      const from = source.get(t)!
      const to = (await d1.prepare(`SELECT * FROM ${t}`).all()).results
      const sum = await checksum(from)
      sums.push(sum)
      report.push({
        table: t,
        d1: to.length,
        postgres: from.length,
        match: from.length === to.length && (await checksum(to)) === sum,
      })
    }
    const match = report.every((r) => r.match)
    // Postgres now holds what D1 holds: a forward copy may run again.
    if (options.write && match) await stamp(query, sums)
    return { written: options.write, match, tables: report }
  })
}
