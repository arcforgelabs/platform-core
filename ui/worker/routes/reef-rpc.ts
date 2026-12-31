import { auditIn } from '../audit'
import { authorizeBox, HttpError } from '../authz'
import { parseClaws } from '../claws'
import type { ConsoleDb } from '../db'
import { installation } from '../installation'
import type { AccountsDirectory } from '../keycloak'
import { claim, current, diagnostics, record, type Job } from '../reef-rpc'
import { SUPPORT_GROUP } from '../staff'
import { json, type Route, type RouteContext } from './context'
import { checkChatRequest } from './tickets'

const reasons = new Set([
  'none_enabled',
  'mixed',
  'unreported',
  'invalid_reply',
  'call_failed',
  'call_timeout',
  'setup_failed',
])
const box = installation.diagnosticsBox
const scope = { account: box, box }
const hidden = () => json({ error: 'not found' }, 404)
const refused = () =>
  json({ error: 'Check unavailable. Refresh and try again.' }, 409)
function directory(claws: KVNamespace, dir: AccountsDirectory, staff?: string) {
  return {
    async owner() {
      const rows = parseClaws(await claws.get('claws')).filter(
        (c) => c.name === box
      )
      if (rows.length !== 1 || rows[0].account !== scope.account)
        throw new HttpError(404, 'not found')
      return scope.account
    },
    // Staff admins are owners of the Staff account, never customer admins.
    async supportMember(uid: string) {
      return (
        !!uid &&
        !!staff &&
        (await dir.verifiedMemberInAnyGroup?.(staff, uid, [
          SUPPORT_GROUP,
          'owners',
        ])) === true
      )
    },
  }
}
function exact(
  value: unknown,
  keys: string[]
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join('|') === keys.sort().join('|') &&
    keys.every((k) => Object.hasOwn(value, k))
  )
}
async function grant(db: ConsoleDb) {
  return db
    .prepare(
      'SELECT id,ends_ms,ended_ms FROM rpc_grants WHERE account_id=? AND box_id=? AND action=?'
    )
    .bind(box, box, 'support.channels.status')
    .first<{ id: string; ends_ms: number; ended_ms: number | null }>()
}

export const handleReef: Route = async (request, ctx) => {
  if (
    ctx.url.pathname !== `/api/claws/${installation.diagnosticsBox}/diagnostics`
  )
    return null
  return reefRequest(request, ctx)
}

export async function reefRequest(
  request: Request,
  ctx: RouteContext,
  staffDb?: () => ConsoleDb
) {
  const staff = ctx.url.pathname === '/api/staff/reef-diagnostics'
  if (staff !== !!staffDb) return hidden()
  if (
    !ctx.reefDiagnostics ||
    !ctx.data ||
    !ctx.dir ||
    !ctx.identity.uid ||
    ctx.url.search
  )
    return hidden()
  const uid = ctx.identity.uid
  const live = directory(ctx.claws, ctx.dir, ctx.staffAccount)
  await live.owner()
  if (staff) {
    if (!(await live.supportMember(uid))) return hidden()
  } else
    await authorizeBox(ctx.dir, ctx.identity, box, box, 'boxes.support.manage')
  const db = staffDb ? staffDb() : await ctx.data.forAccount(scope.account)
  const row = await grant(db)
  const until =
    row && row.ended_ms === null && row.ends_ms > Date.now()
      ? row.ends_ms
      : null
  if (request.method === 'GET') {
    const job =
      staff && until && row
        ? await db
            .prepare(
              `SELECT j.expires_ms,j.result,j.reason,j.checked_ms FROM rpc_jobs j
    JOIN rpc_grants g ON g.id=j.grant_id AND g.account_id=j.account_id AND g.box_id=j.box_id AND g.action=j.action
    WHERE j.account_id=? AND j.box_id=? AND j.grant_id=? AND j.staff_subject=? AND g.ended_ms IS NULL AND g.ends_ms>?
    ORDER BY j.issued_ms DESC,j.id DESC LIMIT 1`
            )
            .bind(box, box, row.id, uid, Date.now())
            .first<{
              expires_ms: number
              result: string | null
              reason: string | null
              checked_ms: number | null
            }>()
        : null
    if (until && until <= Date.now())
      return json({ version: row?.id ?? null, until: null, job: null })
    return json({
      version: row?.id ?? null,
      until,
      ...(!staff && !until && row
        ? {
            lastEnd: row.ended_ms ?? row.ends_ms,
            revoked: row.ended_ms !== null && row.ended_ms < row.ends_ms,
          }
        : {}),
      job: job
        ? {
            state:
              (job.result === 'unknown' && job.reason && reasons.has(job.reason)
                ? job.reason
                : job.result) ??
              (job.expires_ms > Date.now() ? 'waiting' : 'expired'),
            checkedAt: job.checked_ms,
          }
        : null,
    })
  }
  if (
    staff
      ? request.method !== 'POST'
      : !['PUT', 'DELETE'].includes(request.method)
  )
    return hidden()
  const body: unknown = await request.json().catch(() => null)
  const chat =
    !staff &&
    request.method === 'PUT' &&
    exact(body, ['version', 'chatMessage'])
  if (
    (!chat && !exact(body, ['version'])) ||
    body.version !== (row?.id ?? null)
  )
    return refused()
  const api = diagnostics(db, {
    customer: async () => uid,
    support: async () => uid,
  })
  try {
    if (staff) {
      if (!row || !until) return refused()
      await api.issue(scope, row.id, until)
    } else if (request.method === 'PUT') {
      if (
        chat &&
        (until ||
          !(await checkChatRequest(
            db,
            ctx,
            body.chatMessage,
            row?.ended_ms ?? row?.ends_ms ?? 0
          )))
      )
        return refused()
      await api.open(scope, Date.now() + 15 * 60 * 1000, row?.id ?? null)
    } else {
      if (!row) return refused()
      await api.end(scope, row.id)
    }
  } catch {
    return refused()
  }
  await auditIn(
    db,
    uid,
    box,
    staff
      ? 'support.staff.diagnostics'
      : request.method === 'PUT'
        ? 'support.diagnostics.open'
        : 'support.diagnostics.end',
    chat
      ? `${installation.diagnosticsBox}/chat/` + String(body.chatMessage)
      : box
  )
  return json({ ok: true })
}

// Called only after handleRunner verifies the separate service audience and client.
export async function runnerReef(
  request: Request,
  db: ConsoleDb,
  claws: KVNamespace,
  dir: AccountsDirectory | null,
  staff?: string
) {
  if (
    !dir ||
    !staff ||
    new URL(request.url).search ||
    request.method !== 'POST'
  )
    return hidden()
  const live = directory(claws, dir, staff)
  const input: unknown = await request.json().catch(() => null)
  try {
    if (exact(input, ['op']) && input.op === 'next') {
      const now = Date.now()
      const job = await db
        .prepare(
          `SELECT j.id,j.account_id AS account,j.box_id AS box,j.action,j.staff_subject,j.grant_id,j.issued_ms,j.expires_ms
   FROM rpc_jobs j JOIN rpc_grants g ON g.id=j.grant_id AND g.account_id=j.account_id AND g.box_id=j.box_id AND g.action=j.action
   WHERE j.box_id=? AND j.account_id=? AND j.claimed_ms IS NULL AND g.ended_ms IS NULL AND j.expires_ms>? AND g.ends_ms>=j.expires_ms ORDER BY j.issued_ms,j.id LIMIT 1`
        )
        .bind(box, box, now)
        .first<Job>()
      return json({ job, reasons: true })
    }
    if (!exact(input, ['op', 'job']) && !exact(input, ['op', 'job', 'value']))
      return refused()
    if (
      !exact(input.job, [
        'id',
        'account',
        'box',
        'action',
        'staff_subject',
        'grant_id',
        'issued_ms',
        'expires_ms',
      ])
    )
      return refused()
    const job = input.job as Job
    if (
      job.account !== box ||
      job.box !== box ||
      job.action !== 'support.channels.status'
    )
      return refused()
    if (input.op === 'claim') return json({ claimed: await claim(db, job) })
    if (input.op === 'record' && typeof input.value === 'string') {
      await record(db, job, input.value)
      return json({ ok: true })
    }
    const access = await current(db, live, job)
    if (input.op === 'current') return json(access)
    if (input.op !== 'finish' || !exact(input.value, ['state', 'checkedAt']))
      return refused()
    const { state, checkedAt } = input.value
    const now = Date.now()
    if (
      typeof state !== 'string' ||
      (!reasons.has(state) &&
        !['connected', 'disconnected', 'unknown'].includes(state)) ||
      typeof checkedAt !== 'number' ||
      !Number.isSafeInteger(checkedAt) ||
      checkedAt < job.issued_ms ||
      checkedAt > now
    )
      return refused()
    const saved = await db
      .prepare(
        `UPDATE rpc_jobs SET result=?, reason=?, checked_ms=? WHERE id=? AND account_id=? AND box_id=? AND grant_id=? AND result IS NULL AND expires_ms>?
    AND EXISTS (SELECT 1 FROM rpc_grants g WHERE g.id=rpc_jobs.grant_id AND g.ended_ms IS NULL AND g.ends_ms>?)
    AND EXISTS (SELECT 1 FROM rpc_events e WHERE e.job_id=rpc_jobs.id AND e.outcome='checked')
    AND NOT EXISTS (SELECT 1 FROM rpc_events e WHERE e.job_id=rpc_jobs.id AND e.outcome='withheld')`
      )
      .bind(
        reasons.has(state) ? 'unknown' : state,
        reasons.has(state) ? state : null,
        checkedAt,
        job.id,
        box,
        box,
        job.grant_id,
        now,
        now
      )
      .run()
    return saved.meta.changes === 1 ? json({ ok: true }) : refused()
  } catch {
    return refused()
  }
}
