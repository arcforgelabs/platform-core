// Keycloak is authority. D1 holds asks/history, not an effective host grant.
import { authorizeBox, HttpError } from '../authz'
import { parseClaws } from '../claws'
import type { SupportGrant } from '../keycloak'
import { json, type Route } from './context'

const PATH = /^\/api\/claws\/([bc][0-9a-hjkmnp-tv-z]{5})\/support$/
const WEEK = 7 * 24 * 60 * 60 * 1000

export const handleSupport: Route = async (request, ctx) => {
  const match = PATH.exec(ctx.url.pathname)
  if (!match) return null
  if (!ctx.dir || !ctx.data) return json({ error: 'not connected' }, 404)
  const record = parseClaws(await ctx.claws.get('claws')).find(
    (r) => r.name === match[1] && r.account
  )
  if (!record?.account) throw new HttpError(404, 'not found')
  await authorizeBox(
    ctx.dir,
    ctx.identity,
    record.account,
    record.name,
    'boxes.support.manage'
  )
  const db = await ctx.data.forAccount(record.account)
  if (request.method === 'GET') {
    const grant = await ctx.dir.supportGrant(record.account, record.name)
    const events = await db
      .prepare(
        "SELECT actor_uid, action, at FROM account_audit WHERE account_id = ? AND target = ? AND action IN ('support.grant', 'support.end') ORDER BY at DESC, id DESC LIMIT 10"
      )
      .bind(record.account, record.name)
      .all()
    const job = await db
      .prepare(
        "SELECT id, state, requested_at, updated_at FROM backup_requests WHERE account_id = ? AND box_id = ? AND kind = 'support' ORDER BY requested_at DESC, id DESC LIMIT 1"
      )
      .bind(record.account, record.name)
      .first()
    return json({
      grant,
      job,
      events: events.results,
      host_status: 'unverified',
    })
  }
  if (request.method !== 'PUT' && request.method !== 'DELETE')
    return json({ error: 'method not allowed' }, 405)
  let until: string | null = null
  let reason = ''
  const now = Date.now()
  if (request.method === 'PUT') {
    let value: unknown
    try {
      value = await request.json()
    } catch {
      throw new HttpError(400, 'send {until, reason}')
    }
    const v = value as Record<string, unknown> | null
    if (
      !v ||
      Array.isArray(v) ||
      typeof v !== 'object' ||
      Object.keys(v).some((k) => !['until', 'reason'].includes(k)) ||
      typeof v.until !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v.until) ||
      !Number.isFinite(Date.parse(v.until)) ||
      Date.parse(v.until) <= now ||
      Date.parse(v.until) > now + WEEK ||
      typeof v.reason !== 'string' ||
      !v.reason.trim() ||
      v.reason.length > 200
    ) {
      throw new HttpError(
        400,
        'Set an end within 7 days and a reason (1–200 characters).'
      )
    }
    until = new Date(v.until).toISOString()
    reason = v.reason.trim()
  }
  const grant: SupportGrant = {
    until,
    reason,
    granted_by: ctx.identity.uid,
    at: new Date(now).toISOString(),
  }
  // If queueing fails after saving, a repeat is safe. Never say End now
  // closed the host before the job has run.
  await ctx.dir.setSupportGrant(record.account, record.name, grant)
  const id = crypto.randomUUID()
  await db.batch([
    db
      .prepare(
        "INSERT INTO backup_requests (id, account_id, box_id, kind, state, requested_by, requested_at, updated_at) VALUES (?, ?, ?, 'support', 'queued', ?, ?, ?)"
      )
      .bind(id, record.account, record.name, ctx.identity.uid, now, now),
    db
      .prepare(
        'INSERT INTO account_audit (account_id, actor_uid, action, target, at) VALUES (?, ?, ?, ?, ?)'
      )
      .bind(
        record.account,
        ctx.identity.uid,
        until ? 'support.grant' : 'support.end',
        record.name,
        now
      ),
  ])
  return json(
    { grant, request: id, state: 'queued', host_status: 'unverified' },
    202
  )
}
