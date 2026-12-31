// Connect a computer to an agent box (stock OpenClaw node pairing).
//
//   GET    /api/accounts/:id/boxes/:box/devices           requests, devices
//   POST   /api/accounts/:id/boxes/:box/devices/check     read them again
//   POST   /api/accounts/:id/boxes/:box/devices/connect   Owner or Admin:
//                                 connect my own computer, no approval
//   POST   /api/accounts/:id/boxes/:box/devices/requests/:request
//                                 {action: "approve" | "refuse"}
//   DELETE /api/accounts/:id/boxes/:box/devices/:device   remove a computer
//   DELETE /api/accounts/:id/boxes/:box/devices/refusals/:device
//                                 take a refusal back: it may ask again
//
// The person installs the stock OpenClaw app, signs in to the box through
// the box's Cloudflare Access gate and turns on node mode. The box then
// keeps a pending device request (docs: gateway/pairing). The console
// cannot call the box: each ask here is a box job, a row of backup_requests
// (migrations/0016_box_device_jobs.sql) that the gateway's backup runner
// runs with the stock commands (`openclaw devices list`, `devices approve`
// and `nodes approve`, `devices reject`, `devices remove`). One job at a
// time on a box, as for backups and updates.
//
// Who (24 November 2026): a person on the box's user list, and the
// account's Owners and Admins, see the list and may ask for a fresh read.
// Only an Owner or an Admin may approve, refuse or remove. When an Owner or
// an Admin connects their own computer, it "should just work": they click
// Connect this computer, and for 10 minutes the box job approves the one new
// node request. The stock request does not name who sent it, so the click
// is the proof; if two or more new requests come in that time, none is
// approved and each waits for a click. The runner checks each id again on
// the box: an id that is gone fails.
import { audit } from '../audit'
import { allowed, authorize, HttpError } from '../authz'
import { parseClaws, type ClawRecord } from '../claws'
import type { ConsoleDb } from '../db'
import type { Role } from '../keycloak'
import { json, type Route, type RouteContext } from './context'

const ACCOUNT = '(c[0-9a-hjkmnp-tv-z]{5})'
const BOX = '([bc][0-9a-hjkmnp-tv-z]{5})'
// Stock ids: a request is a random UUID; a device id is the hex hash of the
// device's public key.
export const REQUEST_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const DEVICE_ID = /^[0-9a-f]{32,128}$/
const BASE = `^/api/accounts/${ACCOUNT}/boxes/${BOX}/devices`
const LIST = new RegExp(`${BASE}$`)
const CHECK = new RegExp(`${BASE}/check$`)
const CONNECT = new RegExp(`${BASE}/connect$`)
const DECIDE = new RegExp(`${BASE}/requests/([0-9a-f-]{36})$`)
const REMOVE = new RegExp(`${BASE}/([0-9a-f]{32,128})$`)
const ALLOW = new RegExp(`${BASE}/refusals/([0-9a-f]{32,128})$`)

export const DEVICE_KINDS = [
  'devices',
  'device-auto',
  'device-approve',
  'device-refuse',
  'device-remove',
] as const
type DeviceKind = (typeof DEVICE_KINDS)[number]

// What the box gave on its last read (runner.ts checks the shape).
export type DeviceRequest = {
  id: string
  device_id: string
  name: string
  platform: string
  roles: string[]
  requested_at: number
}
export type PairedDevice = {
  id: string
  name: string
  platform: string
  roles: string[]
  connected: boolean
  last_seen: number | null
}
export type DeviceReport = {
  requests: DeviceRequest[]
  devices: PairedDevice[]
  // device-auto: the device it approved, if any.
  approved?: string
}
// How long an Owner's or Admin's own connect stays open.
export const AUTO_WINDOW_MS = 10 * 60 * 1000

class BadRequest extends Error {}

async function box(
  ctx: RouteContext,
  accountId: string,
  boxId: string
): Promise<ClawRecord> {
  const record = parseClaws(await ctx.claws.get('claws')).find(
    (r) => r.name === boxId && r.account === accountId
  )
  // An unknown box is 404, as for an outsider.
  if (!record) throw new HttpError(404, 'not found')
  return record
}

// The caller's role, if they may see this box's devices: an Owner or an
// Admin of the account, or a person on the box's user list.
async function viewer(
  ctx: RouteContext,
  accountId: string,
  boxId: string
): Promise<Role> {
  const role = await authorize(ctx.dir!, ctx.identity, accountId, 'boxes.read')
  if (role === 'owner' || role === 'admin') return role
  const users = await ctx.dir!.boxUsers(accountId, boxId)
  if (!users.some((u) => u.uid === ctx.identity.uid))
    throw new HttpError(404, 'not found')
  return role
}

function parse(text: string | null): DeviceReport | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as DeviceReport
    return Array.isArray(value.requests) && Array.isArray(value.devices)
      ? value
      : null
  } catch {
    return null
  }
}

async function lastRead(db: ConsoleDb, boxId: string) {
  return db
    .prepare(
      `SELECT report, updated_at FROM backup_requests
        WHERE box_id = ? AND kind IN ('devices', 'device-auto', 'device-approve', 'device-refuse', 'device-remove')
          AND report IS NOT NULL
        ORDER BY updated_at DESC LIMIT 1`
    )
    .bind(boxId)
    .first<{ report: string | null; updated_at: number }>()
}

async function openJob(db: ConsoleDb, boxId: string) {
  return db
    .prepare(
      `SELECT id, kind, point, state FROM backup_requests
        WHERE box_id = ? AND state IN ('uploading', 'queued', 'running')
        ORDER BY requested_at LIMIT 1`
    )
    .bind(boxId)
    .first<{ id: string; kind: string; point: string | null; state: string }>()
}

// The last device job that ended, so the page can say if a read or an approval failed.
async function lastDecision(db: ConsoleDb, boxId: string) {
  return db
    .prepare(
      `SELECT kind, point, state, report, updated_at FROM backup_requests
        WHERE box_id = ? AND kind IN ('devices', 'device-auto', 'device-approve', 'device-refuse', 'device-remove')
          AND state IN ('done', 'failed')
        ORDER BY updated_at DESC LIMIT 1`
    )
    .bind(boxId)
    .first<{
      kind: string
      point: string
      state: string
      report: string | null
      updated_at: number
    }>()
}

// The computers an Owner or Admin refused on this box. A refused computer
// stays refused (24 November 2026): its new requests are hidden
// here, and the device jobs refuse them on the box (runner.ts).
export async function refusals(db: ConsoleDb, boxId: string) {
  const rows = await db
    .prepare(
      `SELECT device_id, name, refused_at FROM box_device_refusals
        WHERE box_id = ? ORDER BY refused_at DESC`
    )
    .bind(boxId)
    .all<{ device_id: string; name: string; refused_at: number }>()
  return rows.results
}

async function list(
  db: ConsoleDb,
  record: ClawRecord,
  role: Role
): Promise<Response> {
  const [read, job, decision, refused] = await Promise.all([
    lastRead(db, record.name),
    openJob(db, record.name),
    lastDecision(db, record.name),
    refusals(db, record.name),
  ])
  const report = parse(read?.report ?? null)
  const no = new Set(refused.map((r) => r.device_id))
  const manage = allowed(role, 'boxes.devices.manage')
  return json({
    box: record.name,
    url: `https://${record.hostname}/`,
    can_approve: manage,
    checked_at: read ? read.updated_at : null,
    requests: (report?.requests ?? []).filter((r) => !no.has(r.device_id)),
    refused: manage ? refused : [],
    devices: report?.devices ?? [],
    job: job ? { kind: job.kind, state: job.state } : null,
    last: decision
      ? {
          kind: decision.kind,
          state: decision.state,
          at: decision.updated_at,
          ...(decision.kind === 'device-auto'
            ? { approved: parse(decision.report)?.approved ?? null }
            : {}),
        }
      : null,
  })
}

async function ask(
  ctx: RouteContext,
  db: ConsoleDb,
  record: ClawRecord,
  kind: DeviceKind,
  point: string | null
): Promise<Response> {
  const open = await openJob(db, record.name)
  if (open) {
    // A second read while a read waits is the same ask.
    if (kind === 'devices' && open.kind === 'devices')
      return json({ request: open.id, state: open.state }, 202)
    return json(
      {
        error:
          'Another job is still running on this box. Try again when it ends.',
      },
      409
    )
  }
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .prepare(
      `INSERT INTO backup_requests
         (id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?)`
    )
    .bind(
      id,
      record.account,
      record.name,
      kind,
      point,
      ctx.identity.uid ?? '',
      now,
      now
    )
    .run()
  if (kind !== 'devices')
    await audit(
      ctx,
      record.account!,
      `box.${kind}`,
      kind === 'device-auto' ? record.name : `${record.name}/${point}`
    )
  return json({ request: id, state: 'queued' }, 202)
}

async function action(request: Request): Promise<'approve' | 'refuse'> {
  let value: unknown
  try {
    value = await request.json()
  } catch {
    value = null
  }
  const a = (value as { action?: unknown } | null)?.action
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.keys(value).some((k) => k !== 'action') ||
    (a !== 'approve' && a !== 'refuse')
  )
    throw new BadRequest('send {"action": "approve" | "refuse"}')
  return a
}

export const handleDevices: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  const m = {
    list: LIST.exec(path),
    check: CHECK.exec(path),
    connect: CONNECT.exec(path),
    decide: DECIDE.exec(path),
    remove: REMOVE.exec(path),
    allow: ALLOW.exec(path),
  }
  const hit = m.list ?? m.check ?? m.connect ?? m.decide ?? m.remove ?? m.allow
  if (!hit) return null
  // Fail closed until the order database and the Keycloak bindings exist.
  if (!ctx.data || !ctx.dir) return json({ error: 'not connected' }, 404)
  const [, accountId, boxId] = hit
  try {
    const record = await box(ctx, accountId, boxId)
    const db = await ctx.data.forAccount(accountId)
    if (m.list) {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      return await list(db, record, await viewer(ctx, accountId, boxId))
    }
    if (m.check) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      await viewer(ctx, accountId, boxId)
      return await ask(ctx, db, record, 'devices', null)
    }
    if (m.connect) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      await authorize(ctx.dir, ctx.identity, accountId, 'boxes.devices.manage')
      return await ask(ctx, db, record, 'device-auto', String(Date.now()))
    }
    if (m.decide) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      await authorize(ctx.dir, ctx.identity, accountId, 'boxes.devices.manage')
      const id = m.decide[3]
      if (!REQUEST_ID.test(id)) throw new BadRequest('invalid request id')
      const verb = await action(request)
      // Only a request the box listed on its last read.
      const report = parse((await lastRead(db, record.name))?.report ?? null)
      const asked = report?.requests.find((r) => r.id === id)
      if (!asked) throw new HttpError(404, 'not found')
      const answer = await ask(
        ctx,
        db,
        record,
        verb === 'approve' ? 'device-approve' : 'device-refuse',
        id
      )
      // An Owner or Admin who approves a refused computer changes that no.
      if (verb === 'approve' && answer.status === 202)
        await db
          .prepare(
            'DELETE FROM box_device_refusals WHERE box_id = ? AND device_id = ?'
          )
          .bind(record.name, asked.device_id)
          .run()
      if (verb === 'refuse' && answer.status === 202)
        await db
          .prepare(
            `INSERT INTO box_device_refusals (box_id, device_id, name, refused_by, refused_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (box_id, device_id) DO NOTHING`
          )
          .bind(
            record.name,
            asked.device_id,
            asked.name,
            ctx.identity.uid ?? '',
            Date.now()
          )
          .run()
      return answer
    }
    if (m.allow) {
      if (request.method !== 'DELETE')
        return json({ error: 'method not allowed' }, 405)
      await authorize(ctx.dir, ctx.identity, accountId, 'boxes.devices.manage')
      const device = m.allow[3]
      const done = await db
        .prepare(
          'DELETE FROM box_device_refusals WHERE box_id = ? AND device_id = ?'
        )
        .bind(record.name, device)
        .run()
      if (!done.meta.changes) throw new HttpError(404, 'not found')
      await audit(
        ctx,
        accountId,
        'box.device-allow',
        `${record.name}/${device}`
      )
      return json({ box: record.name, device, refused: false })
    }
    if (request.method !== 'DELETE')
      return json({ error: 'method not allowed' }, 405)
    await authorize(ctx.dir, ctx.identity, accountId, 'boxes.devices.manage')
    const device = m.remove![3]
    const report = parse((await lastRead(db, record.name))?.report ?? null)
    if (!report?.devices.some((d) => d.id === device))
      throw new HttpError(404, 'not found')
    return await ask(ctx, db, record, 'device-remove', device)
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400)
    throw e
  }
}

// The runner's devices report, cut to the fields above; null if it is not
// that shape. Names and systems are the box's text: kept short, shown as text.
const MAX_ITEMS = 100
const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : '')
const roles = (v: unknown) =>
  Array.isArray(v)
    ? v
        .filter((r): r is string => typeof r === 'string')
        .map((r) => r.slice(0, 32))
        .slice(0, 8)
    : []
const time = (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null

export function deviceReport(value: unknown): DeviceReport | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return null
  const { requests, devices } = value as Record<string, unknown>
  if (
    !Array.isArray(requests) ||
    !Array.isArray(devices) ||
    requests.length > MAX_ITEMS ||
    devices.length > MAX_ITEMS
  )
    return null
  const out: DeviceReport = { requests: [], devices: [] }
  const approved = (value as Record<string, unknown>).approved
  if (approved !== undefined && approved !== null) {
    if (typeof approved !== 'string' || !DEVICE_ID.test(approved)) return null
    out.approved = approved
  }
  for (const r of requests) {
    const o = (r ?? {}) as Record<string, unknown>
    if (typeof o.id !== 'string' || !REQUEST_ID.test(o.id)) return null
    if (typeof o.device_id !== 'string' || !DEVICE_ID.test(o.device_id))
      return null
    out.requests.push({
      id: o.id,
      device_id: o.device_id,
      name: text(o.name),
      platform: text(o.platform),
      roles: roles(o.roles),
      requested_at: time(o.requested_at) ?? 0,
    })
  }
  for (const d of devices) {
    const o = (d ?? {}) as Record<string, unknown>
    if (typeof o.id !== 'string' || !DEVICE_ID.test(o.id)) return null
    out.devices.push({
      id: o.id,
      name: text(o.name),
      platform: text(o.platform),
      roles: roles(o.roles),
      connected: o.connected === true,
      last_seen: time(o.last_seen),
    })
  }
  return out
}
