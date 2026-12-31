// Delete a box (platform#819, platform#1026). The account's Owner deletes a
// paid box from its card, like a GitHub repository delete: they type the box
// ID again, after a sign-in less than 10 minutes old.
//
//   GET  /api/claws/:box/removal              the box's latest delete ask
//   GET  /api/high/ready?to=<console path>    back to the console after the
//                                             fresh sign-in
//   POST /api/high/claws/:box/removal {confirm}   ask for the delete
//
// /api/high/ready sends the person to a fresh console sign-in (signin.ts,
// prompt=login, platform#1927) when the last one is older than 10 minutes:
// Keycloak asks the person to sign in again. The Worker checks the sign-in
// time itself (freshSignIn), never the factor: the account's own sign-in
// rule decides that.
//
// The console only records the ask (migrations/0024_box_removals.sql). It
// does not call Stripe. The order runner on the gateway pulls it (runner.ts),
// checks the Owner, the box and the subscription again at the point of
// effect, stops the bill at once (no refund in V0: 5 November 2026),
// takes a last backup and removes the box. The backups stay 30 days.
import { audit } from '../audit'
import { authorizeBox, HttpError } from '../authz'
import { parseClaws, type ClawRecord } from '../claws'
import type { ConsoleDb } from '../db'
import { SIGN_IN } from '../signin'
import { archiveConflict } from './archives'
import { json, type Route, type RouteContext } from './context'

// The path prefix of the customer fresh sign-in.
export const FRESH_PREFIX = '/api/high/'

// A box delete needs a Keycloak sign-in less than 10 minutes old (platform
// #819), with one minute for clocks that differ.
const FRESH_SECONDS = 10 * 60
const SKEW_SECONDS = 60

export function freshSignIn(
  identity: { authTime?: number },
  now = Date.now()
): boolean {
  const t = identity.authTime
  if (!t) return false
  const age = now / 1000 - t
  return age >= -SKEW_SECONDS && age <= FRESH_SECONDS
}

const BOX = '([bc][0-9a-hjkmnp-tv-z]{5})'
const STATE = new RegExp(`^/api/claws/${BOX}/removal$`)
const ASK = new RegExp(`^/api/high/claws/${BOX}/removal$`)
const READY = '/api/high/ready'
// A console page path only: never another site.
const BACK = /^\/[a-z0-9/-]{0,80}$/

type Removal = {
  state: 'requested' | 'removing' | 'removed' | 'halted'
  stage: number
  requested_at: number
}

async function boxRecord(ctx: RouteContext, box: string): Promise<ClawRecord> {
  const record = parseClaws(await ctx.claws.get('claws')).find(
    (r) => r.name === box && r.account
  )
  if (!record || !ctx.dir) throw new HttpError(404, 'not found')
  return record
}

async function latest(db: ConsoleDb, box: string) {
  return db
    .prepare(
      `SELECT state, stage, requested_at FROM box_removals
        WHERE box_id = ? ORDER BY requested_at DESC LIMIT 1`
    )
    .bind(box)
    .first<Removal>()
}

export const handleRemovals: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  // Closed until the order runner takes delete asks (tofu/console
  // box_removals): then no ask waits with nothing to take it.
  if (path === READY) {
    if (request.method !== 'GET') return json({ error: 'not found' }, 404)
    const to = ctx.url.searchParams.get('to') ?? ''
    const back = BACK.test(to) && !to.startsWith('//') ? to : '/'
    // Not fresh yet: the customer flow asks for their own factors.
    const location = ctx.identity.fresh
      ? back
      : `${SIGN_IN}?${new URLSearchParams({ to: `${READY}?${new URLSearchParams({ to: back })}`, fresh: '1' })}`
    return new Response(null, {
      status: 302,
      headers: { location, 'cache-control': 'no-store' },
    })
  }
  if (!ctx.removalsOpen) return null
  const read = STATE.exec(path)
  const ask = ASK.exec(path)
  if (!read && !ask) return null
  if (!ctx.data || !ctx.dir) return json({ error: 'not connected' }, 404)
  const data = ctx.data

  if (read) {
    if (request.method !== 'GET')
      return json({ error: 'method not allowed' }, 405)
    const record = await boxRecord(ctx, read[1])
    await authorizeBox(
      ctx.dir,
      ctx.identity,
      record.account!,
      record.name,
      'boxes.read'
    )
    const db = await data.forAccount(record.account!)
    return json({ removal: await latest(db, record.name) })
  }

  if (request.method !== 'POST')
    return json({ error: 'method not allowed' }, 405)
  const record = await boxRecord(ctx, ask![1])
  await authorizeBox(
    ctx.dir,
    ctx.identity,
    record.account!,
    record.name,
    'boxes.remove'
  )
  const db = await data.forAccount(record.account!)
  if (!ctx.identity.fresh)
    return json(
      {
        error: 'Sign in again to delete this box.',
        reason: 'fresh',
      },
      401
    )
  let value: unknown
  try {
    value = await request.json()
  } catch {
    value = null
  }
  const one =
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1
      ? (value as Record<string, unknown>)
      : {}
  if (one.confirm !== record.name)
    return json(
      { error: `Type the box ID ${record.name} to delete this box.` },
      400
    )
  // Only a box that a paid order built: its subscription is what the
  // runner stops. A box built by hand (c0test) is removed by a journal.
  const order = await db
    .prepare(
      `SELECT o.id FROM runner_orders r JOIN checkout_orders o ON o.id = r.order_id
        WHERE r.box_id = ?1 AND r.state = 'built' AND o.account_id = ?2
          AND o.paid_at IS NOT NULL`
    )
    .bind(record.name, record.account)
    .first<{ id: string }>()
  if (!order)
    return json(
      {
        error:
          'This box has no paid order, so it cannot be deleted here. Contact support.',
      },
      409
    )
  if (
    ctx.archiveBoxes?.has(record.name) &&
    (await archiveConflict(db, record.name))
  )
    return json({ error: 'Unarchive this agent before deleting it.' }, 409)
  const open = await latest(db, record.name)
  if (open)
    return json(
      {
        error:
          open.state === 'removed'
            ? 'This box is already deleted.'
            : 'This box is already being deleted.',
        removal: open,
      },
      409
    )
  const now = Date.now()
  const id = crypto.randomUUID()
  try {
    await db
      .prepare(
        `INSERT INTO box_removals
          (id, account_id, box_id, order_id, requested_by, requested_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)`
      )
      .bind(id, record.account, record.name, order.id, ctx.identity.uid, now)
      .run()
  } catch (e) {
    // Two asks at the same moment: the box index keeps one.
    if (String(e).includes('box lifecycle conflict'))
      return json({ error: 'Unarchive this agent before deleting it.' }, 409)
    if (/UNIQUE/i.test(String(e)))
      return json({ error: 'This box is already being deleted.' }, 409)
    throw e
  }
  await audit(ctx, record.account!, 'box.remove', record.name)
  // A hint only: the runner also looks on its own timer.
  await ctx.queue?.send({
    schema_version: 1,
    source: 'console',
    kind: 'box.destroy',
    account_id: record.account,
    box_id: record.name,
    request_id: id,
  })
  return json(
    {
      removal: {
        state: 'requested',
        stage: 0,
        requested_at: now,
      } satisfies Removal,
    },
    202
  )
}
