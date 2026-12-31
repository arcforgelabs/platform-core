// The nightly copy of the console database (#1909 step 4, plan
// docs/plans/planetscale-postgres.md). PlanetScale keeps its own backups
// for 2 days only, and its restore makes new passwords; this copy is ours.
//
// Each night the Worker's cron (tofu/console backups.tf):
//   1. reads every console table as console_system_login_<slot> (the
//      system scope sees every row), in one REPEATABLE READ READ ONLY
//      transaction, so the copy is one moment of the database;
//   2. gzips it and encrypts it with AES-256-GCM (PG_BACKUP_KEY, a Worker
//      secret from tofu state; the object key is the additional data, so a
//      copy cannot be renamed into another night);
//   3. writes it to R2 arcforge-console-pg-backups (tofu/bootstrap). The
//      bucket lock keeps each copy 35 days: a stolen Worker cannot remove
//      or overwrite one;
//   4. reads it back from R2, decrypts it, and checks each table's row count
//      and checksum against the ones read in step 1.
// A failure is a Worker error report (Sentry, Grafana alert).
//
// No new login and no new box: the system scope already reads every row,
// and the key adds nothing a stolen Worker does not already have.
//
// The runner API's pg/restore (only while CONSOLE_PG_ADMIN is bound) loads
// a copy: write false loads it into temporary tables and compares the
// checksums (the restore test; it changes nothing), write true loads it into
// an empty console schema (a new database after setup).
import { enter, type Pool, type Query, type Row } from '../db'
import { migrations } from './migrations'
import {
  checksum,
  CopyRefused,
  load,
  NAME,
  stamp,
  tables,
  type AdminPool,
} from './setup'

const FORMAT = 'arcforge-console-pg'

// 16:30 UTC: 3:00 in Adelaide in summer, 2:00 in winter. tofu/console
// backups.tf sets the same schedule.
export const BACKUP_CRON = '30 16 * * *'

export type DumpTable = {
  name: string
  columns: string[]
  count: number
  checksum: string
  rows: Row[]
}

export type Dump = {
  format: typeof FORMAT
  version: 1
  at: number
  // The newest Postgres migration in the Worker that made the copy.
  migration: number
  tables: DumpTable[]
}

async function columnsOf(query: Query, schema: string, table: string) {
  return (
    await query(
      `SELECT column_name AS c FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
      [schema, table]
    )
  ).rows.map((r) => r.c as string)
}

// Every console table, parents first, as one moment of the database.
export async function dump(system: Pool, now = Date.now()): Promise<Dump> {
  return system.transaction(async (query) => {
    await query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', [])
    await enter(query, { role: 'system' })
    const order = await tables(query)
    const out: DumpTable[] = []
    for (const name of order) {
      if (!NAME.test(name)) throw new Error('bad table name')
      const rows = (await query(`SELECT * FROM console.${name}`, [])).rows
      out.push({
        name,
        columns: await columnsOf(query, 'console', name),
        count: rows.length,
        checksum: await checksum(rows),
        rows,
      })
    }
    return {
      format: FORMAT,
      version: 1,
      at: now,
      migration: Math.max(...migrations.map((m) => m.version)),
      tables: out,
    }
  })
}

const MAGIC = new TextEncoder().encode('ACPG1')
const IV = 12

export class BackupRefused extends Error {}

async function aesKey(base64: string | undefined) {
  const raw = Uint8Array.from(atob(base64 ?? ''), (c) => c.charCodeAt(0))
  if (raw.length !== 32)
    throw new BackupRefused('PG_BACKUP_KEY is not 32 bytes in base64')
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
}

// A short name for the key (not the key): a copy says which key opens it.
async function keyId(base64: string | undefined) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`console-pg-backup:${base64 ?? ''}`)
  )
  return [...new Uint8Array(digest).slice(0, 8)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

async function streamBytes(
  data: Uint8Array,
  stream: CompressionStream | DecompressionStream
) {
  const out = new Response(
    new Blob([data]).stream().pipeThrough(stream)
  ).arrayBuffer()
  return new Uint8Array(await out)
}

export async function seal(dumped: Dump, key: string, objectKey: string) {
  const plain = await streamBytes(
    new TextEncoder().encode(JSON.stringify(dumped)),
    new CompressionStream('gzip')
  )
  const iv = crypto.getRandomValues(new Uint8Array(IV))
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: new TextEncoder().encode(objectKey),
      },
      await aesKey(key),
      plain
    )
  )
  const out = new Uint8Array(MAGIC.length + IV + sealed.length)
  out.set(MAGIC, 0)
  out.set(iv, MAGIC.length)
  out.set(sealed, MAGIC.length + IV)
  return out
}

export async function open(
  bytes: Uint8Array,
  key: string,
  objectKey: string
): Promise<Dump> {
  if (
    bytes.length < MAGIC.length + IV + 16 ||
    !MAGIC.every((b, i) => bytes[i] === b)
  )
    throw new BackupRefused('not a console backup')
  let plain: Uint8Array
  try {
    plain = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: bytes.slice(MAGIC.length, MAGIC.length + IV),
          additionalData: new TextEncoder().encode(objectKey),
        },
        await aesKey(key),
        bytes.slice(MAGIC.length + IV)
      )
    )
  } catch (e) {
    if (e instanceof BackupRefused) throw e
    throw new BackupRefused(
      'the backup does not open with this key and name (changed, renamed or another key)'
    )
  }
  const dumped = JSON.parse(
    new TextDecoder().decode(
      await streamBytes(plain, new DecompressionStream('gzip'))
    )
  ) as Dump
  if (dumped.format !== FORMAT || dumped.version !== 1)
    throw new BackupRefused('not a console backup of version 1')
  return dumped
}

export type CheckReport = { table: string; rows: number; match: boolean }

// Each table's rows give the count and checksum the copy recorded.
async function verify(dumped: Dump): Promise<CheckReport[]> {
  const out: CheckReport[] = []
  for (const t of dumped.tables)
    out.push({
      table: t.name,
      rows: t.rows.length,
      match:
        t.rows.length === t.count && (await checksum(t.rows)) === t.checksum,
    })
  return out
}

// console/2026/11/26/20261126T153000Z.acpg: one name per night, never reused
// (the bucket lock refuses an overwrite).
export function objectKey(at: number) {
  const iso = new Date(at).toISOString()
  const [d, t] = iso.split('T')
  return `console/${d.replaceAll('-', '/')}/${d.replaceAll('-', '')}T${t
    .slice(0, 8)
    .replaceAll(':', '')}Z.acpg`
}

const OBJECT = /^console\/\d{4}\/\d{2}\/\d{2}\/\d{8}T\d{6}Z\.acpg$/

export type BackupEnv = {
  system: Pool
  bucket: R2Bucket
  key: string
}

export type BackupReport = {
  object: string
  bytes: number
  key_id: string
  tables: CheckReport[]
  match: boolean
}

export async function nightly(
  b: BackupEnv,
  now = Date.now()
): Promise<BackupReport> {
  const dumped = await dump(b.system, now)
  const name = objectKey(now)
  const sealed = await seal(dumped, b.key, name)
  const id = await keyId(b.key)
  const rows = dumped.tables.reduce((n, t) => n + t.count, 0)
  await b.bucket.put(name, sealed, {
    sha256: await crypto.subtle.digest('SHA-256', sealed),
    customMetadata: {
      key_id: id,
      migration: String(dumped.migration),
      tables: String(dumped.tables.length),
      rows: String(rows),
    },
  })
  // Read back what R2 holds, not what was sent.
  const stored = await b.bucket.get(name)
  if (!stored) throw new Error(`console backup ${name} is not in R2`)
  const back = await open(
    new Uint8Array(await stored.arrayBuffer()),
    b.key,
    name
  )
  const report = await verify(back)
  const match =
    report.length === dumped.tables.length &&
    report.every(
      (r, i) =>
        r.match &&
        r.table === dumped.tables[i].name &&
        back.tables[i].checksum === dumped.tables[i].checksum
    )
  if (!match) throw new Error(`console backup ${name} did not read back`)
  return {
    object: name,
    bytes: sealed.length,
    key_id: id,
    tables: report,
    match,
  }
}

// The newest copies, newest first: names, sizes and counts only.
export async function listBackups(bucket: R2Bucket, limit = 7) {
  const found: R2Object[] = []
  let cursor: string | undefined
  do {
    // include is honoured at runtime; workers-types 4 does not type it.
    const page = await bucket.list({
      prefix: 'console/',
      cursor,
      include: ['customMetadata'],
    } as R2ListOptions)
    found.push(...page.objects)
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return found
    .filter((o) => OBJECT.test(o.key))
    .sort((a, b) => (a.key < b.key ? 1 : -1))
    .slice(0, limit)
    .map((o) => ({
      object: o.key,
      bytes: o.size,
      uploaded: o.uploaded.getTime(),
      key_id: o.customMetadata?.key_id ?? '',
      tables: Number(o.customMetadata?.tables ?? 0),
      rows: Number(o.customMetadata?.rows ?? 0),
    }))
}

export async function fetchBackup(
  bucket: R2Bucket,
  key: string,
  name?: string
): Promise<{ object: string; dumped: Dump }> {
  const object = name ?? (await listBackups(bucket, 1))[0]?.object
  if (!object) throw new BackupRefused('there is no console backup yet')
  if (!OBJECT.test(object)) throw new BackupRefused('not a backup name')
  const stored = await bucket.get(object)
  if (!stored) throw new BackupRefused('there is no backup with that name')
  return {
    object,
    dumped: await open(new Uint8Array(await stored.arrayBuffer()), key, object),
  }
}

export type RestoreReport = {
  object: string
  written: boolean
  match: boolean
  tables: { table: string; backup: number; postgres: number; match: boolean }[]
}

// write false: the restore test. The copy goes into temporary tables shaped
// like the console tables (named pg_temp.<table> each time), and
// the transaction always rolls back: the console tables are not touched.
// write true: into an empty console schema, then the copy stamp, so a
// forward copy (pg/copy) can still tell its own rows.
export async function restore(
  target: { admin: AdminPool } | { system: Pool },
  object: string,
  dumped: Dump,
  options: { write: boolean }
): Promise<RestoreReport> {
  // The restore test runs as the system scope (it may make temporary
  // tables, pg/setup.ts) or the admin; a write needs the admin.
  if (options.write && !('admin' in target))
    throw new Error('a restore that writes needs the admin pool')
  const run = <T>(fn: (query: Query) => Promise<T>): Promise<T> =>
    'admin' in target
      ? target.admin.transaction(({ query }) => fn(query))
      : target.system.transaction(fn)
  const result = await run(async (query) => {
    if (options.write)
      await query(
        `SELECT set_config('role', 'console_owner', true), set_config('search_path', 'console', true)`,
        []
      )
    else if ('system' in target) await enter(query, { role: 'system' })
    else
      await query(
        `SELECT set_config('search_path', 'console, pg_temp', true)`,
        []
      )
    const order = await tables(query)
    const names = dumped.tables.map((t) => t.name)
    // A table the copy has and this database lacks would lose rows. A
    // table that a later migration added stays empty.
    const extra = names.filter((n) => !order.includes(n))
    if (extra.length)
      throw new CopyRefused(
        'the backup has tables this database lacks (a migration is missing here)'
      )
    // An older copy may lack columns that a later migration added: each
    // such column must take a default or NULL. A column the copy has and
    // this database lacks would lose values.
    const named = new Map<string, string[]>()
    for (const t of dumped.tables) {
      if (!NAME.test(t.name)) throw new Error('bad table name')
      const now = (
        await query(
          `SELECT column_name AS c,
                    is_nullable = 'YES' OR column_default IS NOT NULL
                      OR is_identity = 'YES' OR is_generated = 'ALWAYS' AS optional
               FROM information_schema.columns
              WHERE table_schema = 'console' AND table_name = $1`,
          [t.name]
        )
      ).rows as { c: string; optional: boolean }[]
      const have = new Set(now.map((r) => r.c))
      if (!t.columns.every((c) => have.has(c)))
        throw new CopyRefused(
          `the backup's ${t.name} has columns this database lacks`
        )
      const added = now.filter((r) => !t.columns.includes(r.c))
      if (added.some((r) => !r.optional))
        throw new CopyRefused(
          `${t.name} has a required column the backup lacks`
        )
      named.set(t.name, t.columns)
    }
    const at = (t: string) => (options.write ? t : `pg_temp.${t}`)
    if (options.write) {
      const held = await query(
        `SELECT ${order
          .map((t) => `(SELECT count(*) FROM ${t})`)
          .join(' + ')} AS n`,
        []
      )
      if (Number(held.rows[0].n) > 0)
        throw new CopyRefused(
          'the console tables are not empty: restore writes only into a new database'
        )
    } else {
      for (const t of order)
        await query(
          `CREATE TEMPORARY TABLE pg_temp.${t} (LIKE console.${t} INCLUDING DEFAULTS INCLUDING IDENTITY INCLUDING GENERATED) ON COMMIT DROP`,
          []
        )
    }
    const source = new Map(dumped.tables.map((t) => [t.name, t.rows]))
    // order is the database's, parents first.
    await load(
      query,
      order,
      source,
      options.write,
      named,
      options.write ? 'console' : 'pg_temp'
    )
    const report: RestoreReport['tables'] = []
    const sums: string[] = []
    for (const t of order) {
      const all = (await query(`SELECT * FROM ${at(t)}`, [])).rows
      sums.push(await checksum(all))
      const want = dumped.tables.find((d) => d.name === t)
      if (!want) {
        report.push({
          table: t,
          backup: 0,
          postgres: all.length,
          match: all.length === 0,
        })
        continue
      }
      // The copy's own columns: a later column holds its default.
      const rows = all.map((r) =>
        Object.fromEntries(want.columns.map((c) => [c, r[c]]))
      )
      report.push({
        table: t,
        backup: want.count,
        postgres: rows.length,
        match:
          rows.length === want.count &&
          (await checksum(rows)) === want.checksum,
      })
    }
    const match = report.every((r) => r.match)
    if (options.write && !match) throw new RestoreMismatch(report)
    if (options.write) await stamp(query, sums)
    if (!options.write) throw new RestoreMismatch(report, true)
    return { object, written: true, match, tables: report }
  }).catch((e) => {
    if (e instanceof RestoreMismatch)
      return {
        object,
        written: false,
        match: e.check && e.report.every((r) => r.match),
        tables: e.report,
      }
    throw e
  })
  return result
}

// Ends the transaction with a rollback and carries the report out.
class RestoreMismatch extends Error {
  constructor(
    readonly report: RestoreReport['tables'],
    readonly check = false
  ) {
    super('restore rolled back')
  }
}
