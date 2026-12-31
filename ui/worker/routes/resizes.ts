// Resize a box (platform#814, platform#1026). The account's Owner grows a
// paid Team box to a bigger size of the same build, from its card. Up only:
// Vultr resizes up only, and the disk grows with the plan.
//
//   GET  /api/claws/:box/resize          the box's size, the bigger sizes on
//                                        sale and the latest resize ask
//   POST /api/claws/:box/resize {sku}    ask for a bigger size
//
// The sizes on sale come from tofu/console box_resizes (BOX_SIZES): only
// catalogue sizes with a locked price (26 November 2026: draft
// sizes are not on sale until he locks their prices). Empty: these routes
// answer 404.
//
// The console only records the ask (migrations/0025_box_resizes.sql). It
// does not call Stripe. The order runner on the gateway pulls it (runner.ts),
// checks the Owner, the box, the size and the subscription again at the
// point of effect, moves the subscription to the bigger price (the prorated
// part of the month is charged now) and resizes the host in place. The box
// restarts once.
import { audit } from '../audit'
import { authorizeBox, HttpError } from '../authz'
import { parseClaws, type ClawRecord } from '../claws'
import type { ConsoleDb } from '../db'
import { archiveConflict } from './archives'
import { json, type Route, type RouteContext } from './context'

const BOX = '([bc][0-9a-hjkmnp-tv-z]{5})'
const PATH = new RegExp(`^/api/claws/${BOX}/resize$`)
const SKU = /^[a-z0-9][a-z0-9-]{0,31}$/

type Size = {
  sku: string
  label: string
  price_aud_month: number
  grows_from: string[]
}

type Resize = {
  to_sku: string
  state: 'requested' | 'resizing' | 'resized' | 'halted'
  stage: number
  requested_at: number
}

// The bigger sizes on sale (tofu/console box_resizes). A bad value is no
// size: the routes then answer 404 rather than sell a wrong one.
function boxSizes(raw: string | undefined): Size[] {
  try {
    const rows: unknown = JSON.parse(raw || '[]')
    if (!Array.isArray(rows)) return []
    const ok = rows.every(
      (s) =>
        s &&
        typeof s.sku === 'string' &&
        SKU.test(s.sku) &&
        typeof s.label === 'string' &&
        typeof s.price_aud_month === 'number' &&
        s.price_aud_month > 0 &&
        Array.isArray(s.grows_from) &&
        s.grows_from.every((g: unknown) => typeof g === 'string')
    )
    return ok ? (rows as Size[]) : []
  } catch {
    return []
  }
}

async function boxRecord(ctx: RouteContext, box: string): Promise<ClawRecord> {
  const record = parseClaws(await ctx.claws.get('claws')).find(
    (r) => r.name === box && r.account
  )
  if (!record || !ctx.dir) throw new HttpError(404, 'not found')
  return record
}

// The paid order that built the box, and the size it is on now: the order's
// product, or the size of its last finished resize.
async function current(db: ConsoleDb, box: string, account: string) {
  const order = await db
    .prepare(
      `SELECT o.id, o.sku FROM runner_orders r JOIN checkout_orders o ON o.id = r.order_id
        WHERE r.box_id = ?1 AND r.state = 'built' AND o.account_id = ?2
          AND o.paid_at IS NOT NULL AND COALESCE(o.request_livemode, 1) <> 0`
    )
    .bind(box, account)
    .first<{ id: string; sku: string }>()
  if (!order) return null
  const grown = await db
    .prepare(
      `SELECT to_sku FROM box_resizes WHERE box_id = ? AND state = 'resized'
        ORDER BY requested_at DESC LIMIT 1`
    )
    .bind(box)
    .first<{ to_sku: string }>()
  return { order: order.id, sku: grown?.to_sku ?? order.sku }
}

async function latest(db: ConsoleDb, box: string) {
  return db
    .prepare(
      `SELECT to_sku, state, stage, requested_at FROM box_resizes
        WHERE box_id = ? ORDER BY requested_at DESC LIMIT 1`
    )
    .bind(box)
    .first<Resize>()
}

export const handleResizes: Route = async (request, ctx) => {
  const m = PATH.exec(ctx.url.pathname)
  if (!m) return null
  const sizes = boxSizes(ctx.resizeSizes)
  if (!sizes.length || !ctx.data || !ctx.dir)
    return json({ error: 'not found' }, 404)
  const record = await boxRecord(ctx, m[1])
  const account = record.account!

  if (request.method === 'GET') {
    await authorizeBox(
      ctx.dir,
      ctx.identity,
      account,
      record.name,
      'boxes.read'
    )
    const db = await ctx.data.forAccount(account)
    const now = await current(db, record.name, account)
    return json({
      sku: now?.sku ?? null,
      sizes: now
        ? sizes
            .filter((s) => s.grows_from.includes(now.sku))
            .map(({ sku, label, price_aud_month }) => ({
              sku,
              label,
              price_aud_month,
            }))
        : [],
      resize: await latest(db, record.name),
    })
  }
  if (request.method !== 'POST')
    return json({ error: 'method not allowed' }, 405)
  await authorizeBox(
    ctx.dir,
    ctx.identity,
    account,
    record.name,
    'boxes.resize'
  )
  const db = await ctx.data.forAccount(account)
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
  const now = await current(db, record.name, account)
  if (!now)
    return json(
      {
        error:
          'This box has no paid order, so it cannot be resized here. Contact support.',
      },
      409
    )
  const size = sizes.find(
    (s) => s.sku === one.sku && s.grows_from.includes(now.sku)
  )
  if (!size)
    return json({ error: 'Choose one of the bigger sizes of this box.' }, 400)
  const removal = await db
    .prepare('SELECT 1 AS n FROM box_removals WHERE box_id = ?')
    .bind(record.name)
    .first()
  if (removal) return json({ error: 'This box is being deleted.' }, 409)
  if (
    ctx.archiveBoxes?.has(record.name) &&
    (await archiveConflict(db, record.name))
  )
    return json({ error: 'Unarchive this agent before resizing it.' }, 409)
  const open = await latest(db, record.name)
  if (open && open.state !== 'resized')
    return json(
      { error: 'This box is already being resized.', resize: open },
      409
    )
  const at = Date.now()
  const id = crypto.randomUUID()
  try {
    await db
      .prepare(
        `INSERT INTO box_resizes
          (id, account_id, box_id, order_id, from_sku, to_sku, requested_by, requested_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`
      )
      .bind(
        id,
        account,
        record.name,
        now.order,
        now.sku,
        size.sku,
        ctx.identity.uid,
        at
      )
      .run()
  } catch (e) {
    // Two asks at the same moment: the open index keeps one.
    if (String(e).includes('box lifecycle conflict'))
      return json({ error: 'Unarchive this agent before resizing it.' }, 409)
    if (/UNIQUE/i.test(String(e)))
      return json({ error: 'This box is already being resized.' }, 409)
    throw e
  }
  await audit(ctx, account, 'box.resize', record.name)
  // A hint only: the runner also looks on its own timer.
  await ctx.queue?.send({
    schema_version: 1,
    source: 'console',
    kind: 'box.resize',
    account_id: account,
    box_id: record.name,
    request_id: id,
  })
  return json(
    {
      resize: {
        to_sku: size.sku,
        state: 'requested',
        stage: 0,
        requested_at: at,
      } satisfies Resize,
    },
    202
  )
}
