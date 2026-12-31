// The nightly copy (pg/backup.ts): it reads every row as the system scope,
// is encrypted and read back from R2, and a restore test changes nothing.
// A restore into a new database gives the same rows and working identities.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { enter, pgDatabase, type ConsoleDb } from '../db'
import {
  BACKUP_CRON,
  BackupRefused,
  fetchBackup,
  listBackups,
  nightly,
  objectKey,
  open,
  restore,
  seal,
} from './backup'
import { CopyRefused } from './setup'
import { testPools, type TestPools } from './test-pool'

const KEY = btoa(
  String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i))
)
const OTHER = btoa(String.fromCharCode(...new Array(32).fill(7)))
const AT = Date.UTC(2026, 10, 26, 16, 30, 0)

let mf: Miniflare
let bucket: R2Bucket
let pools: TestPools
let system: ConsoleDb

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'pg-backup',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          r2Buckets: { PG_BACKUPS: 'pg-backups' },
        },
      ],
    })
  )
  bucket = (await mf.getR2Bucket(
    'PG_BACKUPS',
    'pg-backup'
  )) as unknown as R2Bucket
  pools = await testPools()
  system = pgDatabase(pools.system, { role: 'system' })
  await system.batch([
    system
      .prepare(
        'INSERT INTO account_audit (account_id, actor_uid, action, target, at) VALUES (?, ?, ?, ?, ?)'
      )
      .bind('cabcde', 'u-1', 'member.add', 'u-2', 1_700_000_000_000),
    system
      .prepare(
        `INSERT INTO support_tickets (id, account_id, title, opened_by, opened_name, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind('t1', 'cother', 'Help', 'u-1', 'Ann', 'console', 1, 2),
    system
      .prepare(
        'INSERT INTO support_messages (ticket_id, author_uid, author_name, author_kind, body, at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .bind('t1', 'u-1', 'Ann', 'customer', 'It "broke" ✓', 3),
  ])
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})

const count = async (db: ConsoleDb, table: string) =>
  db.prepare(`SELECT count(*) AS n FROM ${table}`).first('n')

it('uses the expected nightly UTC schedule', () => {
  expect(BACKUP_CRON).toBe('30 16 * * *')
})

it('copies every row of every account, encrypted, and reads it back', async () => {
  const done = await nightly({ system: pools.system, bucket, key: KEY }, AT)
  expect(done.object).toBe('console/2026/11/26/20261126T163000Z.acpg')
  expect(done.match).toBe(true)
  const rows = Object.fromEntries(done.tables.map((t) => [t.table, t.rows]))
  expect(rows).toMatchObject({
    account_audit: 1,
    support_tickets: 1,
    support_messages: 1,
  })
  // Ciphertext: no row value is in the object.
  const stored = new Uint8Array(
    await (await bucket.get(done.object))!.arrayBuffer()
  )
  expect(new TextDecoder().decode(stored)).not.toContain('member.add')
  expect((await listBackups(bucket))[0]).toMatchObject({
    object: done.object,
    key_id: done.key_id,
    rows: 3,
  })
})

it('opens only with its key and its own name', async () => {
  const name = objectKey(AT)
  const bytes = new Uint8Array(await (await bucket.get(name))!.arrayBuffer())
  await expect(open(bytes, OTHER, name)).rejects.toThrow(BackupRefused)
  await expect(open(bytes, KEY, objectKey(AT - 86_400_000))).rejects.toThrow(
    BackupRefused
  )
  const changed = bytes.slice()
  changed[changed.length - 1] ^= 1
  await expect(open(changed, KEY, name)).rejects.toThrow(BackupRefused)
})

it('tests a restore without touching the console tables', async () => {
  const { object, dumped } = await fetchBackup(bucket, KEY)
  const before = await count(system, 'support_messages')
  const r = await restore({ system: pools.system }, object, dumped, {
    write: false,
  })
  expect(r).toMatchObject({ object, written: false, match: true })
  expect(r.tables.every((t) => t.match)).toBe(true)
  expect(await count(system, 'support_messages')).toBe(before)
  // A copy whose rows do not give its checksum fails the test.
  const bad = structuredClone(dumped)
  bad.tables.find((t) => t.name === 'support_tickets')!.rows[0].title = 'X'
  expect(
    (await restore({ system: pools.system }, object, bad, { write: false }))
      .match
  ).toBe(false)
})

it('a temporary table never hides a console table from the system scope', async () => {
  // The system scope may make temporary tables (the restore test). One left
  // on a pooled connection must not change what later system reads see.
  const n = await pools.system.transaction(async (query) => {
    await enter(query, { role: 'system' })
    await query('CREATE TEMPORARY TABLE support_tickets (id text)', [])
    return Number(
      (await query('SELECT count(*) AS n FROM support_tickets', [])).rows[0].n
    )
  })
  expect(n).toBe(1)
})

it('refuses a restore into a database with rows, or with other columns', async () => {
  const { object, dumped } = await fetchBackup(bucket, KEY)
  await expect(
    restore({ admin: pools.admin }, object, dumped, { write: true })
  ).rejects.toThrow(CopyRefused)
  const other = structuredClone(dumped)
  other.tables[0].columns.push('extra')
  await expect(
    restore({ system: pools.system }, object, other, { write: false })
  ).rejects.toThrow(CopyRefused)
})

it('restores into a new database: same rows, and new rows still get ids', async () => {
  const { object, dumped } = await fetchBackup(bucket, KEY)
  const fresh = await testPools()
  const r = await restore({ admin: fresh.admin }, object, dumped, {
    write: true,
  })
  expect(r).toMatchObject({ written: true, match: true })
  const db = pgDatabase(fresh.system, { role: 'system' })
  expect(
    await db.prepare('SELECT body FROM support_messages').first('body')
  ).toBe('It "broke" ✓')
  await db
    .prepare(
      'INSERT INTO support_messages (ticket_id, author_uid, author_name, author_kind, body, at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .bind('t1', 'u-1', 'Ann', 'customer', 'again', 4)
    .run()
  expect(await count(db, 'support_messages')).toBe(2)
}, 60000)

it('writes a new name each night and seals with a fresh IV', async () => {
  const { dumped } = await fetchBackup(bucket, KEY)
  const a = await seal(dumped, KEY, 'n')
  const b = await seal(dumped, KEY, 'n')
  expect(a.slice(5, 17)).not.toEqual(b.slice(5, 17))
  expect(objectKey(AT + 1000)).not.toBe(objectKey(AT))
})

it('restores an older copy after a later migration added columns and a table', async () => {
  const { object, dumped } = await fetchBackup(bucket, KEY)
  const fresh = await testPools()
  // Migration N+1: a column with a default, a nullable one, a new table.
  await fresh.pg.exec(`
    SET ROLE console_owner;
    ALTER TABLE console.support_tickets ADD COLUMN priority text NOT NULL DEFAULT 'normal';
    ALTER TABLE console.support_messages ADD COLUMN edited_at bigint;
    CREATE TABLE console.later_table (id text PRIMARY KEY);
    GRANT SELECT ON console.later_table TO console_system;
    RESET ROLE;`)
  const check = await restore({ system: fresh.system }, object, dumped, {
    write: false,
  })
  expect(check.match).toBe(true)
  const r = await restore({ admin: fresh.admin }, object, dumped, {
    write: true,
  })
  expect(r).toMatchObject({ written: true, match: true })
  const db = pgDatabase(fresh.system, { role: 'system' })
  expect(
    await db.prepare('SELECT priority FROM support_tickets').first('priority')
  ).toBe('normal')
  // A required column with no default cannot be filled: refused.
  const strict = await testPools()
  await strict.pg.exec(`
    SET ROLE console_owner;
    ALTER TABLE console.support_tickets ADD COLUMN owner_uid text NOT NULL;
    RESET ROLE;`)
  await expect(
    restore({ system: strict.system }, object, dumped, { write: false })
  ).rejects.toThrow(/required column/)
}, 60000)
