// Box backups (platform#1052, docs/plans/agent-backup-import.md).
//
//   GET    /api/backups                       the boxes the person manages
//   POST   /api/backups/:box          {on}    turn the schedule on or off
//   POST   /api/backups/:box/now              back up now
//   POST   /api/backups/:box/restore          501 in V0: Arc Forge support
//                                             restores (V0.5); automatic in V1
//   DELETE /api/backups/:box[/:point]         501 in V0: stock OpenClaw has
//                                             no delete; retention prunes
//   POST   /api/claws/:box/export             a fresh plain archive
//   GET    /api/claws/:box/export/:request    download that archive
//   POST   /api/claws/:box/update             stock `openclaw update` on the
//                                             box, then its settings again
//   POST   /api/claws/:box/import    {bytes}  start an upload of a stock archive
//   PUT    /api/claws/:box/import/:request/:n?upload=  one part, raw bytes
//   POST   /api/claws/:box/import/:request/done  {upload, parts}  queue it
//
// Import (V0, 17 November 2026): the person uploads one archive made
// by stock `openclaw backup create` on their own machine. Its agent becomes
// this box's agent (an imported agent lands in its own box). The gateway's
// backup runner takes the upload to the box, which checks it and switches
// with a safety backup first; the console shows the job's report.
//
// The console only records the ask (migrations/0010_box_backups.sql). The
// gateway's backup runner pulls it (runner.ts) and runs the stock OpenClaw
// backup command on the box. Box keys stay on the box: an archive holds
// agent data only (platform#1452). An update is a box job of the same kind
// (migrations/0011_box_update_jobs.sql), so it never races a backup. Owners
// and Admins of the box's account may do this; a User may not.
import { audit } from '../audit'
import { authorizeBox, blockedFrom, HttpError } from '../authz'
import { parseClaws, type ClawRecord } from '../claws'
import type { ConsoleData, ConsoleDb } from '../db'
import { json, type Route, type RouteContext } from './context'

const BOX = '([bc][0-9a-hjkmnp-tv-z]{5})'
// A stock offsite key: UTC time, eight hex characters (docs/cli/backup.md).
export const POINT_KEY = /^\d{8}T\d{6}Z-[0-9a-f]{8}\.tar\.gz$/
const POINT = '(\\d{8}T\\d{6}Z-[0-9a-f]{8}\\.tar\\.gz)'
const UUID =
  '([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})'
const LIST = /^\/api\/backups$/
const SCHEDULE = new RegExp(`^/api/backups/${BOX}$`)
const NOW = new RegExp(`^/api/backups/${BOX}/now$`)
const RESTORE = new RegExp(`^/api/backups/${BOX}/restore$`)
const ONE = new RegExp(`^/api/backups/${BOX}/${POINT}$`)
const EXPORT = new RegExp(`^/api/claws/${BOX}/export$`)
const DOWNLOAD = new RegExp(`^/api/claws/${BOX}/export/${UUID}$`)
const UPDATE = new RegExp(`^/api/claws/${BOX}/update$`)
const IMPORT = new RegExp(`^/api/claws/${BOX}/import$`)
export const IMPORT_PART = new RegExp(
  `^/api/claws/${BOX}/import/${UUID}/(\\d{1,5})$`
)
const IMPORT_DONE = new RegExp(`^/api/claws/${BOX}/import/${UUID}/done$`)
// The largest archive the console takes, and its parts: R2 multipart parts
// of one size, read whole (uploadPart needs a known length).
export const IMPORT_MAX_BYTES = 5 * 1024 ** 3
export const IMPORT_PART_BYTES = 32 * 1024 * 1024
const MAX_PARTS = Math.ceil(IMPORT_MAX_BYTES / IMPORT_PART_BYTES)
// An upload that never finished stops holding the box after a day; the
// bucket's lifecycle rule aborts its parts (tofu/bootstrap).
const UPLOAD_LIFE_MS = 24 * 60 * 60 * 1000
// A download link works for one day after the archive is made.
export const EXPORT_LIFE_MS = 24 * 60 * 60 * 1000

export type Kind =
  'on' | 'off' | 'now' | 'restore' | 'delete' | 'export' | 'update' | 'import'
type Point = { id: string; at: string; kind: string }

class BadRequest extends Error {}

async function body(request: Request): Promise<Record<string, unknown>> {
  let value: unknown
  try {
    value = await request.json()
  } catch {
    value = null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new BadRequest('send a JSON object')
  return value as Record<string, unknown>
}

function only(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some((k) => !keys.includes(k)))
    throw new BadRequest('unknown field')
}

// The box and its account, if the person is an Owner or Admin there. An
// unknown box, or a box of an account the person is not in, is 404.
async function managedBox(
  ctx: RouteContext,
  boxId: string
): Promise<ClawRecord> {
  const record = parseClaws(await ctx.claws.get('claws')).find(
    (r) => r.name === boxId && r.account
  )
  if (!record || !ctx.dir) throw new HttpError(404, 'not found')
  await authorizeBox(
    ctx.dir,
    ctx.identity,
    record.account!,
    record.name,
    'boxes.backups.manage'
  )
  return record
}

async function openRequest(db: ConsoleDb, boxId: string) {
  await db
    .prepare(
      `UPDATE backup_requests SET state = 'failed', updated_at = ?1
        WHERE box_id = ?2 AND state = 'uploading' AND updated_at < ?3`
    )
    .bind(Date.now(), boxId, Date.now() - UPLOAD_LIFE_MS)
    .run()
  return db
    .prepare(
      `SELECT id, kind, state FROM backup_requests
        WHERE box_id = ? AND state IN ('uploading', 'queued', 'running') LIMIT 1`
    )
    .bind(boxId)
    .first<{ id: string; kind: string; state: string }>()
}

async function ask(
  ctx: RouteContext,
  db: ConsoleDb,
  record: ClawRecord,
  kind: Kind,
  point: string | null = null,
  start?: (id: string) => Promise<Record<string, unknown>>
): Promise<Response> {
  // One job at a time on a box: a restore must not race a backup.
  const open = await openRequest(db, record.name)
  if (open)
    return json(
      {
        error:
          'Another job (a backup or an update) is still running on this box. Try again when it ends.',
      },
      409
    )
  const id = crypto.randomUUID()
  const now = Date.now()
  const extra = start ? await start(id) : {}
  await db
    .prepare(
      `INSERT INTO backup_requests
         (id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at, object)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      record.account,
      record.name,
      kind,
      point,
      start ? 'uploading' : 'queued',
      ctx.identity.uid ?? '',
      now,
      now,
      start ? importObject(record.name, id) : null
    )
    .run()
  await audit(
    ctx,
    record.account!,
    kind === 'update' ? 'box.update' : `backup.${kind}`,
    point ? `${record.name}/${point}` : record.name
  )
  if (start) return json({ request: id, state: 'uploading', ...extra }, 201)
  return json({ request: id, state: 'queued' }, 202)
}

// An upload's object name is fixed by its ask, in the export bucket.
const importObject = (box: string, id: string) => `imports/${box}/${id}.tar.gz`

function startImport(
  ctx: RouteContext,
  db: ConsoleDb,
  record: ClawRecord,
  value: Record<string, unknown>
): Promise<Response> {
  only(value, ['bytes'])
  const { bytes } = value
  if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 1)
    throw new BadRequest('send {"bytes": the archive size}')
  if (bytes > IMPORT_MAX_BYTES)
    return Promise.resolve(
      json({ error: 'The archive is larger than 5 GB.' }, 413)
    )
  const exports = ctx.exports
  if (!exports) throw new HttpError(404, 'not found')
  return ask(ctx, db, record, 'import', null, async (id) => {
    const upload = await exports.createMultipartUpload(
      importObject(record.name, id),
      { httpMetadata: { contentType: 'application/gzip' } }
    )
    return { upload: upload.uploadId, part_bytes: IMPORT_PART_BYTES }
  })
}

// The ask of an upload still in progress, for this box.
async function uploading(db: ConsoleDb, box: string, id: string) {
  const row = await db
    .prepare(
      `SELECT state, object FROM backup_requests
        WHERE id = ? AND box_id = ? AND kind = 'import'`
    )
    .bind(id, box)
    .first<{ state: string; object: string }>()
  if (!row) throw new HttpError(404, 'not found')
  if (row.state !== 'uploading') throw new BadRequest('this upload is finished')
  return row.object
}

async function putImportPart(
  ctx: RouteContext,
  db: ConsoleDb,
  record: ClawRecord,
  id: string,
  n: number,
  request: Request
): Promise<Response> {
  const exports = ctx.exports
  if (!exports) throw new HttpError(404, 'not found')
  const uploadId = ctx.url.searchParams.get('upload') ?? ''
  const length = Number(request.headers.get('content-length') ?? 'NaN')
  if (n < 1 || n > MAX_PARTS) throw new BadRequest(`part is 1 to ${MAX_PARTS}`)
  if (!uploadId || uploadId.length > 1024)
    throw new BadRequest('name the upload')
  if (!Number.isInteger(length) || length < 1 || length > IMPORT_PART_BYTES)
    throw new BadRequest('a part is 1 byte to 32 MiB')
  const key = await uploading(db, record.name, id)
  const bytes = await request.arrayBuffer()
  if (bytes.byteLength !== length) throw new BadRequest('send the whole part')
  const part = await exports
    .resumeMultipartUpload(key, uploadId)
    .uploadPart(n, bytes)
  return json({ part: part.partNumber, etag: part.etag })
}

async function finishImport(
  ctx: RouteContext,
  db: ConsoleDb,
  record: ClawRecord,
  id: string,
  value: Record<string, unknown>
): Promise<Response> {
  const exports = ctx.exports
  if (!exports) throw new HttpError(404, 'not found')
  only(value, ['upload', 'parts'])
  const { upload, parts } = value
  if (typeof upload !== 'string' || !upload || upload.length > 1024)
    throw new BadRequest('name the upload')
  if (!Array.isArray(parts) || parts.length < 1 || parts.length > MAX_PARTS)
    throw new BadRequest('parts is a list of {part, etag}')
  const list = parts.map((p, i) => {
    const { part, etag } = (p ?? {}) as Record<string, unknown>
    if (part !== i + 1 || typeof etag !== 'string' || etag.length > 256)
      throw new BadRequest('parts is a list of {part, etag}, in order')
    return { partNumber: part, etag }
  })
  const key = await uploading(db, record.name, id)
  const done = await exports.resumeMultipartUpload(key, upload).complete(list)
  if (done.size > IMPORT_MAX_BYTES) {
    await exports.delete(key)
    await db
      .prepare(
        `UPDATE backup_requests SET state = 'failed', updated_at = ? WHERE id = ?`
      )
      .bind(Date.now(), id)
      .run()
    return json({ error: 'The archive is larger than 5 GB.' }, 413)
  }
  await db
    .prepare(
      `UPDATE backup_requests SET state = 'queued', updated_at = ?
        WHERE id = ? AND state = 'uploading'`
    )
    .bind(Date.now(), id)
    .run()
  await audit(ctx, record.account!, 'backup.import', `${record.name}/${id}`)
  return json({ request: id, state: 'queued' }, 202)
}

// The import job's report: counts and names only, as the runner sent it.
function report(text: string | null): Record<string, unknown> | null {
  if (!text) return null
  try {
    const value = JSON.parse(text)
    return typeof value === 'object' && value && !Array.isArray(value)
      ? value
      : null
  } catch {
    return null
  }
}

function points(text: string | null | undefined): Point[] {
  if (!text) return []
  try {
    const list = JSON.parse(text)
    return Array.isArray(list) ? (list as Point[]) : []
  } catch {
    return []
  }
}

async function list(ctx: RouteContext, data: ConsoleData): Promise<Response> {
  if (!ctx.dir || !ctx.identity.uid) return json({ error: 'not found' }, 404)
  const managed = new Set(
    (await ctx.dir.accountsOf(ctx.identity.uid))
      .filter((a) => a.role === 'owner' || a.role === 'admin')
      .map((a) => a.id)
  )
  const mine = parseClaws(await ctx.claws.get('claws')).filter(
    (r) => r.account && managed.has(r.account)
  )
  // A box the caller is blocked from is gone for them (authz.ts). An Owner
  // is never on a no-access list.
  const blocked = await Promise.all(
    mine.map((r) => blockedFrom(ctx.dir!, r.account!, r.name, ctx.identity.uid))
  )
  const boxes = mine
    .filter((_, i) => !blocked[i])
    .sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name))
  const out = []
  for (const r of boxes) {
    const db = await data.forAccount(r.account!)
    const seen = await db
      .prepare('SELECT state, points FROM box_backups WHERE box_id = ?')
      .bind(r.name)
      .first<{ state: 'on' | 'off'; points: string }>()
    const recent = await db
      .prepare(
        `SELECT id, kind, point, state, updated_at, object, report FROM backup_requests
          WHERE box_id = ? ORDER BY requested_at DESC LIMIT 20`
      )
      .bind(r.name)
      .all<{
        id: string
        kind: Kind
        point: string | null
        state: string
        updated_at: number
        object: string | null
        report: string | null
      }>()
    const rows = recent.results
    const open = rows.find(
      (q) =>
        q.state === 'uploading' || q.state === 'queued' || q.state === 'running'
    )
    const imported = rows.find((q) => q.kind === 'import')
    const restore = rows.find((q) => q.kind === 'restore')
    const exported = rows.find((q) => q.kind === 'export')
    const updated = rows.find((q) => q.kind === 'update')
    out.push({
      claw: r.name,
      label: r.label || r.name,
      // No receipt means the installed schedule has not been checked.
      state: seen?.state ?? 'unknown',
      every: '6 h',
      keeps: '7 daily, 4 weekly, 12 monthly',
      points: points(seen?.points),
      importAvailable: Boolean(ctx.exports),
      ...(open ? { job: { kind: open.kind, state: open.state } } : {}),
      ...(restore && restore.point
        ? {
            restore: {
              state:
                restore.state === 'done'
                  ? 'done'
                  : restore.state === 'failed'
                    ? 'failed'
                    : 'running',
              point: restore.point,
              at: new Date(restore.updated_at).toISOString(),
            },
          }
        : {}),
      ...(exported
        ? {
            export: {
              id: exported.id,
              state:
                exported.state === 'done' &&
                Date.now() - exported.updated_at > EXPORT_LIFE_MS
                  ? 'expired'
                  : exported.state,
              at: new Date(exported.updated_at).toISOString(),
            },
          }
        : {}),
      ...(updated
        ? {
            update: {
              state: updated.state,
              at: new Date(updated.updated_at).toISOString(),
            },
          }
        : {}),
      ...(imported
        ? {
            import: {
              id: imported.id,
              state: imported.state,
              at: new Date(imported.updated_at).toISOString(),
              ...(imported.report ? { report: report(imported.report) } : {}),
            },
          }
        : {}),
    })
  }
  return json(out)
}

async function download(
  ctx: RouteContext,
  db: ConsoleDb,
  record: ClawRecord,
  requestId: string
): Promise<Response> {
  const row = await db
    .prepare(
      `SELECT state, updated_at, object FROM backup_requests
        WHERE id = ? AND box_id = ? AND kind = 'export'`
    )
    .bind(requestId, record.name)
    .first<{ state: string; updated_at: number; object: string | null }>()
  if (
    !row ||
    row.state !== 'done' ||
    !row.object ||
    Date.now() - row.updated_at > EXPORT_LIFE_MS ||
    !ctx.exports
  )
    throw new HttpError(404, 'not found')
  const file = await ctx.exports.get(row.object)
  if (!file) throw new HttpError(404, 'not found')
  await audit(
    ctx,
    record.account!,
    'backup.download',
    `${record.name}/${requestId}`
  )
  return new Response(file.body, {
    headers: {
      'content-type': 'application/gzip',
      'content-disposition': `attachment; filename="${record.name}-openclaw-backup.tar.gz"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

// Stock OpenClaw has no command that deletes one offsite backup; retention
// removes old ones after each backup. V0 says so instead of pretending.
const notYet = () =>
  json(
    {
      error: 'Deleting backups is not available yet.',
    },
    501
  )

export const handleBackups: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  const m = {
    list: LIST.exec(path),
    schedule: SCHEDULE.exec(path),
    now: NOW.exec(path),
    restore: RESTORE.exec(path),
    one: ONE.exec(path),
    exp: EXPORT.exec(path),
    dl: DOWNLOAD.exec(path),
    update: UPDATE.exec(path),
    imp: IMPORT.exec(path),
    part: IMPORT_PART.exec(path),
    impDone: IMPORT_DONE.exec(path),
  }
  if (!Object.values(m).some(Boolean)) return null
  // Fail closed until the order database and the Keycloak bindings exist.
  if (!ctx.data || !ctx.dir) return json({ error: 'not connected' }, 404)
  const data = ctx.data
  // The box, after the caller is authorised for it, and its account's rows.
  const managed = async (boxId: string) => {
    const record = await managedBox(ctx, boxId)
    return { record, db: await data.forAccount(record.account!) }
  }
  const method = request.method
  try {
    if (m.list) {
      if (method !== 'GET') return json({ error: 'method not allowed' }, 405)
      return await list(ctx, data)
    }
    if (m.dl) {
      if (method !== 'GET') return json({ error: 'method not allowed' }, 405)
      const { record, db } = await managed(m.dl[1])
      return await download(ctx, db, record, m.dl[2])
    }
    if (m.schedule) {
      const { record, db } = await managed(m.schedule[1])
      if (method === 'DELETE') return notYet()
      if (method !== 'POST') return json({ error: 'method not allowed' }, 405)
      const value = await body(request)
      only(value, ['on'])
      if (typeof value.on !== 'boolean')
        throw new BadRequest('send {"on": true | false}')
      if (value.on)
        return json({ error: 'New backup schedules are paused.' }, 409)
      return await ask(ctx, db, record, 'off')
    }
    if (m.one) {
      if (method !== 'DELETE') return json({ error: 'method not allowed' }, 405)
      await managedBox(ctx, m.one[1])
      return notYet()
    }
    if (m.part) {
      if (method !== 'PUT') return json({ error: 'method not allowed' }, 405)
      const { record, db } = await managed(m.part[1])
      return await putImportPart(
        ctx,
        db,
        record,
        m.part[2],
        Number(m.part[3]),
        request
      )
    }
    if (method !== 'POST') return json({ error: 'method not allowed' }, 405)
    if (m.imp) {
      const { record, db } = await managed(m.imp[1])
      return await startImport(ctx, db, record, await body(request))
    }
    if (m.impDone) {
      const { record, db } = await managed(m.impDone[1])
      return await finishImport(
        ctx,
        db,
        record,
        m.impDone[2],
        await body(request)
      )
    }
    const asked = m.now ?? m.exp ?? m.update
    if (asked) {
      const { record, db } = await managed(asked[1])
      if (m.now) return json({ error: 'New backups are paused.' }, 409)
      return await ask(ctx, db, record, m.exp ? 'export' : 'update')
    }
    // Restore (17 November 2026): not in V0. Arc Forge support
    // restores by hand in V0.5, through tested support lanes; automatic
    // restore is V1. The route stays, so the answer is clear.
    await managedBox(ctx, m.restore![1])
    return json(
      {
        error:
          'Restore is not in the console yet. Contact Arc Forge support and name the backup time; we restore it for you.',
      },
      501
    )
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400)
    throw e
  }
}
