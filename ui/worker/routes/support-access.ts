// Customer-set staff support access, mirror lane (docs/support-access.md,
// build step 2). The console writes grant lines only; the gateway users job
// is the one writer of group memberships (Keycloak 26.8.1: a permission on
// a parent group does not cover its child groups, proved 24 Nov 2026).
//
//   /api/claws/:box/support/access          box levels, Owner or Admin
//   /api/accounts/:id/support/access        account levels, Owner only
//   /api/accounts/:id/support/access/boxes  the big standing switch, Owner
//
// GET lists the grants. PUT {level, until, reason} sets one level: an ISO
// end time within 7 days, or null for standing access. DELETE ?level=x ends
// one level. One line per level: a new PUT replaces the old line.
// Secure Shell stays with the support_grant dialog (routes/support.ts).
// Nothing here opens a door by itself: the gateway reads these lines.
import { ACCOUNT_ID } from '../access'
import { audit } from '../audit'
import { authorize, authorizeBox, HttpError } from '../authz'
import { parseClaws } from '../claws'
import { ConflictError } from '../keycloak'
import {
  ACCOUNT_LEVELS,
  BOX_LEVELS,
  decodeGrant,
  encodeGrant,
  GrantError,
  isOpen,
  LEVELS,
  REASON_MAX,
  checkGrant,
  type Grant,
  type Level,
  type Scope,
} from '../support-grants'
import { json, type Route, type RouteContext } from './context'

const BOX_PATH = /^\/api\/claws\/([bc][0-9a-hjkmnp-tv-z]{5})\/support\/access$/
const ACCOUNT_PATH = /^\/api\/accounts\/([a-z0-9]{6})\/support\/access$/
const SWITCH_PATH = /^\/api\/accounts\/([a-z0-9]{6})\/support\/access\/boxes$/

type Stored = { grants: Grant[]; invalid: number }

// Read one scope's lines. A line that does not decode is counted, never
// shown as a grant, and dropped on the next write: the gateway ignores it.
async function read(ctx: RouteContext, scope: Scope): Promise<Stored> {
  const box = scope.kind === 'box' ? scope.box : null
  const lines = await ctx.dir!.supportGrants(scope.account, box)
  const now = Date.now()
  const grants: Grant[] = []
  let invalid = 0
  for (const line of lines) {
    try {
      grants.push(decodeGrant(line, scope, now))
    } catch {
      invalid++
    }
  }
  return { grants, invalid }
}

// Write back only valid, open grants: an ended timed grant goes away.
async function write(ctx: RouteContext, scope: Scope, grants: Grant[]) {
  const box = scope.kind === 'box' ? scope.box : null
  const now = Date.now()
  await ctx.dir!.setSupportGrants(
    scope.account,
    box,
    grants.filter((g) => isOpen(g, now)).map(encodeGrant)
  )
}

// Keycloak has no compare-and-set, so two changes to one scope can race:
// each reads the old lines and the last write wins. Read back after the
// write and try again until this change holds, so an ended grant never
// comes back unseen. Give up with 409 after three tries.
async function change(
  ctx: RouteContext,
  scope: Scope,
  edit: (grants: Grant[]) => Grant[],
  holds: (grants: Grant[]) => boolean
): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await write(ctx, scope, edit((await read(ctx, scope)).grants))
    if (holds((await read(ctx, scope)).grants)) return
  }
  throw new ConflictError(
    'another change was saved at the same time; try again'
  )
}

function view(g: Grant) {
  return {
    level: g.level,
    source: g.source,
    until: g.until,
    at: g.at,
    by: g.approval.kind === 'yubikey-job' ? null : g.approval.uid,
    reason: g.reason,
  }
}

async function body(request: Request): Promise<Record<string, unknown>> {
  let value: unknown
  try {
    value = await request.json()
  } catch {
    throw new HttpError(400, 'send JSON')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new HttpError(400, 'send an object')
  return value as Record<string, unknown>
}

function level(value: unknown, allowedLevels: readonly Level[]): Level {
  if (typeof value !== 'string' || !allowedLevels.includes(value as Level))
    throw new HttpError(400, `level must be one of ${allowedLevels.join(', ')}`)
  return value as Level
}

function reason(value: unknown): string {
  const r = typeof value === 'string' ? value.trim() : ''
  if (!r || r.length > REASON_MAX)
    throw new HttpError(400, `give a reason (1-${REASON_MAX} characters)`)
  return r
}

// Build and check one customer or standing grant. GrantError is the
// caller's mistake (too long, Owner as standing): answer 400.
function build(
  scope: Scope,
  lvl: Level,
  until: unknown,
  why: string,
  uid: string,
  now: number
): Grant {
  // Accept any ISO form ("...T00:00:00Z"); store the one toISOString form.
  let end: string | null = null
  if (until !== null) {
    const t = typeof until === 'string' ? Date.parse(until) : NaN
    if (!/^\d{4}-\d\d-\d\dT/.test(String(until)) || !Number.isFinite(t))
      throw new HttpError(400, 'until is an ISO time, or null for standing')
    end = new Date(t).toISOString()
  }
  const g: Grant = {
    lane: LEVELS[lvl].lane,
    level: lvl,
    scope,
    source: end === null ? 'standing' : 'customer',
    role: 'support',
    holders: [],
    until: end,
    at: new Date(now).toISOString(),
    reason: why,
    approval: { kind: 'customer', uid },
  }
  try {
    checkGrant(g, now)
    encodeGrant(g)
  } catch (e) {
    if (e instanceof GrantError) throw new HttpError(400, e.message)
    throw e
  }
  if (g.until !== null && Date.parse(g.until) <= now)
    throw new HttpError(400, 'the end is in the past')
  return g
}

async function scoped(
  request: Request,
  ctx: RouteContext,
  scope: Scope,
  allowedLevels: readonly Level[]
): Promise<Response> {
  const target = scope.kind === 'box' ? scope.box : 'account'
  if (request.method === 'GET') {
    const { grants, invalid } = await read(ctx, scope)
    const now = Date.now()
    return json({
      grants: grants.filter((g) => isOpen(g, now)).map(view),
      invalid,
      levels: allowedLevels,
    })
  }
  const uid = ctx.identity.uid
  if (!uid) throw new HttpError(404, 'not found')
  if (request.method === 'PUT') {
    const v = await body(request)
    if (Object.keys(v).some((k) => !['level', 'until', 'reason'].includes(k)))
      throw new HttpError(400, 'send {level, until, reason}')
    const lvl = level(v.level, allowedLevels)
    const g = build(scope, lvl, v.until, reason(v.reason), uid, Date.now())
    await change(
      ctx,
      scope,
      (grants) => [...grants.filter((x) => x.level !== lvl), g],
      (grants) => grants.some((x) => x.level === lvl && x.at === g.at)
    )
    await audit(ctx, scope.account, 'support.access.grant', `${target}/${lvl}`)
    return json({ grant: view(g) })
  }
  if (request.method === 'DELETE') {
    const lvl = level(ctx.url.searchParams.get('level'), allowedLevels)
    await change(
      ctx,
      scope,
      (grants) => grants.filter((x) => x.level !== lvl),
      (grants) => !grants.some((x) => x.level === lvl)
    )
    await audit(ctx, scope.account, 'support.access.end', `${target}/${lvl}`)
    return json({ ended: lvl })
  }
  return json({ error: 'method not allowed' }, 405)
}

// The big switch. On: one standing grant at the chosen box level on every
// box in the account, replacing that box's standing line. Off: every
// standing box line goes; timed customer grants stay to their end. After
// it, each box's own setting is the override.
async function bigSwitch(
  request: Request,
  ctx: RouteContext,
  account: string
): Promise<Response> {
  if (request.method !== 'PUT')
    return json({ error: 'method not allowed' }, 405)
  const uid = ctx.identity.uid
  if (!uid) throw new HttpError(404, 'not found')
  const v = await body(request)
  if (Object.keys(v).some((k) => !['on', 'level', 'reason'].includes(k)))
    throw new HttpError(400, 'send {on, level, reason}')
  if (typeof v.on !== 'boolean') throw new HttpError(400, 'on is true or false')
  const boxes = parseClaws(await ctx.claws.get('claws'))
    .filter((r) => r.account === account)
    .map((r) => r.name)
  const now = Date.now()
  const lvl = v.on ? level(v.level, BOX_LEVELS) : null
  const why = v.on ? reason(v.reason) : ''
  // One audit row per box, written as each box changes, so a failure part
  // way through still shows which boxes changed.
  for (const box of boxes) {
    const scope: Scope = { kind: 'box', account, box }
    const g = lvl ? build(scope, lvl, null, why, uid, now) : null
    await change(
      ctx,
      scope,
      (grants) => {
        const kept = grants.filter((x) => x.source !== 'standing')
        return g ? [...kept.filter((x) => x.level !== g.level), g] : kept
      },
      (grants) =>
        g
          ? grants.some((x) => x.level === g.level && x.at === g.at)
          : !grants.some((x) => x.source === 'standing')
    )
    await audit(
      ctx,
      account,
      v.on ? 'support.access.all-on' : 'support.access.all-off',
      lvl ? `${box}/${lvl}` : box
    )
  }
  return json({ on: v.on, level: lvl, boxes })
}

export const handleSupportAccess: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  const b = BOX_PATH.exec(path)
  const a = ACCOUNT_PATH.exec(path)
  const s = SWITCH_PATH.exec(path)
  if (!b && !a && !s) return null
  if (!ctx.dir) return json({ error: 'not connected' }, 404)
  if (b) {
    const record = parseClaws(await ctx.claws.get('claws')).find(
      (r) => r.name === b[1] && r.account
    )
    if (!record?.account) throw new HttpError(404, 'not found')
    await authorizeBox(
      ctx.dir,
      ctx.identity,
      record.account,
      record.name,
      'boxes.support.manage'
    )
    return scoped(
      request,
      ctx,
      { kind: 'box', account: record.account, box: record.name },
      BOX_LEVELS
    )
  }
  const account = (a ?? s)![1]
  if (!ACCOUNT_ID.test(account)) throw new HttpError(404, 'not found')
  await authorize(ctx.dir, ctx.identity, account, 'support.account.manage')
  if (s) return bigSwitch(request, ctx, account)
  return scoped(request, ctx, { kind: 'account', account }, ACCOUNT_LEVELS)
}
