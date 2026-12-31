// The console runner API (platform#1078): the order runner on
// The gateway service pulls its work here and reports back. The gateway takes
// no inbound call; it calls out, through its own Access app with one service
// token (tofu/console runner.tf), and the Worker checks that token's
// audience and client ID itself (access.ts verifyService).
//
//   GET  /api/runner/orders       paid orders not yet built, each with its
//                                 signed progress; the halt latch; how many
//                                 orders are halted
//   GET  /api/runner/orders/:id   one order's row and progress (resume)
//   POST /api/runner/orders/:id   {state, stage, box_id}
//   POST /api/runner/orders/:id/progress  {progress}  the runner's own state
//   POST /api/runner/halt         {tag}  set the halt latch
//   POST /api/runner/halt/clear   {tag}  clear it, only with the same tag
//   POST /api/runner/pg/setup     {}  Postgres roles, schema, login passwords
//   POST /api/runner/pg/copy      {write?}  D1 to Postgres; counts and matches
//   POST /api/runner/pg/copy-back {write?}  Postgres to D1, for a rollback
//                                 (both only while CONSOLE_PG_ADMIN is bound)
//   GET  /api/runner/pg/backups   the newest nightly copies (pg/backup.ts):
//                                 names, sizes and counts
//   POST /api/runner/pg/restore   {write?, object?}  the newest copy (or
//                                 that one): write false is the restore
//                                 test (system scope); write true loads an
//                                 empty database (CONSOLE_PG_ADMIN bound and
//                                 the write freeze on)
//   GET  /api/runner/removals     box delete asks not yet done
//                                 (routes/removals.ts)
//   POST /api/runner/removals/:id {state, stage}
//   GET  /api/runner/resizes      box resize asks not yet done
//                                 (routes/resizes.ts)
//   POST /api/runner/resizes/:id {state, stage}
//   GET  /api/runner/backups      backup asks not yet done (routes/backups.ts)
//   POST /api/runner/backups/:id  {state, object?}
//   POST /api/runner/boxes/:box/backups  {state, points}  what the box has
//   GET  /api/runner/boxes/:box/devices/refused  computers refused there
//   POST /api/runner/backups/:id/upload             start an export upload
//   PUT  /api/runner/backups/:id/upload/:n?upload=  one part, raw bytes
//   POST /api/runner/backups/:id/upload/done        {upload, parts}
//   GET  /api/runner/backups/:id/import             the archive an Owner or
//                                                   Admin uploaded for import
//
// An export archive reaches the export bucket in parts of at most 32 MiB, so
// no request passes the Workers body limit and the gateway holds no bucket
// key: the runner token is the only key (tofu/console runner.tf).
//
// The gateway keeps no order state of its own (the rebuildable gateway):
// its progress for each order lives here, signed by the runner, and a
// rebuilt gateway reads it back. The Worker stores it and gives it back; it
// never reads inside it, and the runner refuses a value it did not sign.
//
// Nothing here is build authority. The runner checks each order again with
// Stripe and Keycloak (platform-order-runner, stage 1). These routes only
// say what to look at, and record what the runner did, so the console can
// show it. Box user changes need no route: platform-box-users-sync on the
// gateway reads the Keycloak groups itself (docs/gateway-access.md).
import { AccessError, verifyService } from './access'
import { devCredit } from './billing/dev-credit'
import { gatewayCheck, type BoxStatusEnv } from './box-status'
import { trialFrom, type CheckoutEnv } from './checkout'
import { consoleData, pgBackupData, pgSetupData, trialData } from './data'
import type { ConsoleDb } from './db'
import { installation } from './installation'
import { BackupRefused, fetchBackup, listBackups, restore } from './pg/backup'
import { copy, copyBack, CopyRefused, setup } from './pg/setup'
import { POINT_KEY } from './routes/backups'
import {
  readStaffBoxBuild,
  reportStaffBoxBuild,
} from './routes/box-build-requests'
import { json } from './routes/context'
import { DEVICE_KINDS, deviceReport, refusals } from './routes/devices'

export interface RunnerEnv extends CheckoutEnv, BoxStatusEnv {
  ACCESS_TEAM_DOMAIN: string
  // tofu/console runner.tf: the runner Access app's audience and the
  // service token's client ID. With either unset the API answers 404.
  RUNNER_ACCESS_AUD?: string
  RUNNER_CLIENT_ID?: string
  STAFF_PREVIEW_ACCESS_AUD?: string
  STAFF_PREVIEW_CLIENT_ID?: string
  // tofu/console exports.tf: plain export archives, kept one day.
  BOX_EXPORTS?: R2Bucket
}

const UUID =
  '([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})'
const BOX_ID = /^[bc][0-9a-hjkmnp-tv-z]{5}$/
const SUPPORT_RECEIPT = new RegExp(
  `^/api/runner/support-receipt-1534(?:/${UUID})?$`
)
const STAFF_PREVIEW = new RegExp(`^/api/runner/staff-preview/${UUID}$`)
const STAFF_BOX = new RegExp(`^/api/runner/staff-box-builds/${UUID}$`)
const ORDER = new RegExp(`^/api/runner/orders/${UUID}$`)
const TRIAL_CLAIM = new RegExp(`^/api/runner/orders/${UUID}/trial-claim$`)
const TRIAL_PREFIX = 'target2-claimed:'
const TRIAL_EXPIRY = new RegExp(`^/api/runner/orders/${UUID}/trial-expiry$`)
const FUNDING = new RegExp(`^/api/runner/orders/${UUID}/funding$`)
const HEALTH = new RegExp(`^/api/runner/orders/${UUID}/health$`)
const PROGRESS = new RegExp(`^/api/runner/orders/${UUID}/progress$`)
// platform-order-runner MAX_PROGRESS: one order's signed progress.
export const MAX_PROGRESS = 24 * 1024
const HALT_TAGS = ['console', 'orders', 'manual'] as const
const BACKUP = new RegExp(`^/api/runner/backups/${UUID}$`)
const REMOVAL = new RegExp(`^/api/runner/removals/${UUID}$`)
// What the runner may write over each removal state. A removed box stays
// removed; a halted one goes back to removing only on a resume.
const REMOVAL_MOVES: Record<string, readonly string[]> = {
  requested: ['removing', 'halted'],
  removing: ['removing', 'removed', 'halted'],
  halted: ['removing', 'halted'],
  removed: [],
}
const ARCHIVE = new RegExp(`^/api/runner/archives/${UUID}$`)
const RESIZE = new RegExp(`^/api/runner/resizes/${UUID}$`)
// What the runner may write over each resize state, as for removals.
const RESIZE_MOVES: Record<string, readonly string[]> = {
  requested: ['resizing', 'halted'],
  resizing: ['resizing', 'resized', 'halted'],
  halted: ['resizing', 'halted'],
  resized: [],
}
const UPLOAD = new RegExp(`^/api/runner/backups/${UUID}/upload$`)
const PART = new RegExp(`^/api/runner/backups/${UUID}/upload/(\\d{1,5})$`)
const UPLOAD_DONE = new RegExp(`^/api/runner/backups/${UUID}/upload/done$`)
const IMPORT_GET = new RegExp(`^/api/runner/backups/${UUID}/import$`)
// The import job's report: counts and names only (platform-backup-runner REPORT).
const MAX_REPORT = 8 * 1024
// A box's device list: up to 200 entries of about 200 bytes each.
const MAX_DEVICE_REPORT = 48 * 1024
// R2: every part but the last has the same size, at least 5 MiB.
// 32 MiB: a part is read whole, well inside the Worker's 128 MB memory.
export const PART_BYTES = 32 * 1024 * 1024
const MAX_PARTS = 10000
// The computers refused on a box: the device jobs refuse their new requests.
const BOX_REFUSED =
  /^\/api\/runner\/boxes\/([bc][0-9a-hjkmnp-tv-z]{5})\/devices\/refused$/
const BOX_BACKUPS =
  /^\/api\/runner\/boxes\/([bc][0-9a-hjkmnp-tv-z]{5})\/backups$/
// A plain export in the export bucket: exports/<box>/<request id>.tar.gz
const EXPORT_OBJECT =
  /^exports\/[bc][0-9a-hjkmnp-tv-z]{5}\/[0-9a-f-]{36}\.tar\.gz$/
const POINT_KINDS = ['scheduled', 'manual', 'before-restore'] as const
const MAX_POINTS = 200
const STATES = ['building', 'built', 'halted'] as const
const MAX_BODY = 1024
// A box's backup list: up to 200 points of about 90 bytes each.
const MAX_LIST_BODY = 32 * 1024
const PAGE = 20

const RECEIPT_START = Date.parse('2026-11-19T00:00:00Z')
// The saved/queued receipt was posted at 11:59:07 UTC. Its second is
// inclusive; its timestamp is not the submission time.
const RECEIPT_END = Date.parse('2026-11-19T11:59:08Z')

async function supportReceipt(db: ConsoleDb, requestId: string | null) {
  const { results } = await db
    .prepare(
      `WITH candidates AS (
        SELECT id AS request_id, account_id, box_id, kind, state,
               requested_by, requested_at, updated_at
        FROM backup_requests
        WHERE account_id = '${installation.staffAccount}' AND box_id = '${installation.staffAccount}' AND kind = 'support'
          AND requested_at >= ?1 AND requested_at < ?2
          AND (CAST(?3 AS TEXT) IS NULL OR id = CAST(?3 AS TEXT))
        LIMIT 2
      )
      SELECT c.request_id, c.box_id, c.kind, c.state, c.requested_at, c.updated_at,
             CASE WHEN COUNT(a.id) = 1 AND MAX(a.action) = 'support.grant'
                  THEN 1 ELSE 0 END AS grant_matches
      FROM candidates c
      LEFT JOIN account_audit a
        ON a.account_id = c.account_id AND a.target = c.box_id
        AND a.actor_uid = c.requested_by AND a.at = c.requested_at
        AND a.action IN ('support.grant', 'support.end')
      GROUP BY c.request_id, c.box_id, c.kind, c.state, c.requested_at, c.updated_at`
    )
    .bind(RECEIPT_START, RECEIPT_END, requestId)
    .all<{ request_id: string; grant_matches: number | null }>()
  if (results.length === 0) return json({ lookup: 'not_found' })
  if (results.length > 1) return json({ lookup: 'ambiguous' })
  const { grant_matches, ...request } = results[0]
  if (grant_matches !== 1 || !new RegExp(`^${UUID}$`).test(request.request_id))
    return json({ lookup: 'unconfirmed_grant' })
  // An audit match is not independent evidence of the original UUID.
  return json({ lookup: requestId === null ? 'candidate' : 'matched', request })
}

class BadRequest extends Error {}

async function body(
  request: Request,
  max = MAX_BODY
): Promise<Record<string, unknown>> {
  const type = request.headers.get('content-type') ?? ''
  const length = Number(request.headers.get('content-length') ?? 'NaN')
  if (!type.startsWith('application/json')) throw new BadRequest('send JSON')
  if (!Number.isFinite(length) || length > max)
    throw new BadRequest('too large')
  let value: unknown
  try {
    value = JSON.parse(await request.text())
  } catch {
    throw new BadRequest('send JSON')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new BadRequest('send a JSON object')
  return value as Record<string, unknown>
}

function only(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some((k) => !keys.includes(k)))
    throw new BadRequest('unknown field')
}

// A private runner readiness check, also used before each trial frame.
// Only the runner can read the global halt. Expose one boolean and no
// database handle, caller-supplied lookup or account data to the relay.
export async function target2Built(env: RunnerEnv) {
  const db = consoleData(env)?.system()
  if (!db || !env.PAYG_TEST_SETTINGS || !trialFrom(env)) return false
  const p = JSON.parse(env.PAYG_TEST_SETTINGS)
  return !!(await db
    .prepare(
      `SELECT 1 AS ok FROM checkout_orders o JOIN runner_orders r ON o.id=r.order_id
    WHERE o.id=? AND o.account_id='${installation.trialAccount}' AND o.created_by=? AND o.origin='prepaid-sandbox'
    AND o.request_livemode=0 AND o.sku='personal' AND o.price_id=? AND o.paid_at>=? AND o.paid_at<?
    AND o.selection=? AND r.box_id='${installation.trialAccount}' AND r.state='built' AND r.stage=9
    AND NOT EXISTS(SELECT 1 FROM runner_halt WHERE id=1)
    AND NOT EXISTS(SELECT 1 FROM stripe_events WHERE order_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM box_removals WHERE order_id=o.id OR box_id='${installation.trialAccount}')`
    )
    .bind(
      p.order,
      p.uid,
      p.price,
      p.start,
      p.expires,
      JSON.stringify([
        p.candidate,
        p.price,
        p.usageProduct,
        p.stripeAccount,
        p.hourlyE8,
        p.holdE8,
        p.expires,
      ])
    )
    .first())
}

export async function handleRunner(
  request: Request,
  env: RunnerEnv,
  deps: {
    verify?: typeof verifyService
    reef?: (db: ConsoleDb) => Promise<Response>
  } = {}
): Promise<Response> {
  // Fail closed: no runner app, no token or no order table, no API.
  const db = consoleData(env)?.system()
  if (!env.RUNNER_ACCESS_AUD || !env.RUNNER_CLIENT_ID || !db)
    return json({ error: 'not found' }, 404)
  const url = new URL(request.url)
  const path = url.pathname
  const preview = STAFF_PREVIEW.exec(path)
  const audience = preview
    ? env.STAFF_PREVIEW_ACCESS_AUD
    : env.RUNNER_ACCESS_AUD
  const clientId = preview ? env.STAFF_PREVIEW_CLIENT_ID : env.RUNNER_CLIENT_ID
  // Reject a missing or reused identity. Never retry with the other login.
  if (
    !audience ||
    !clientId ||
    (preview &&
      (audience === env.RUNNER_ACCESS_AUD || clientId === env.RUNNER_CLIENT_ID))
  )
    return json({ error: 'not found' }, 404)
  try {
    await (deps.verify ?? verifyService)(request, {
      teamDomain: env.ACCESS_TEAM_DOMAIN,
      audience,
      clientId,
    })
  } catch (e) {
    if (e instanceof AccessError) return json({ error: 'forbidden' }, 403)
    throw e
  }
  if (preview) {
    if (request.method !== 'GET')
      return json({ error: 'method not allowed' }, 405)
    const account = request.headers.get('X-Staff-Build-Account')
    if (!account || url.search) return json({ error: 'not found' }, 404)
    return await readStaffBoxBuild(db, preview[1], account)
  }
  try {
    const dev = /^\/api\/runner\/dev-credit\/(quote|intent|claim|wallet)$/.exec(
      path
    )
    if (dev) {
      const ledger = devCredit(env)
      if (!ledger) return json({ error: 'not found' }, 404)
      const action = dev[1]
      if (action === 'intent') {
        if (
          request.method !== 'GET' ||
          url.searchParams.size !== 1 ||
          !url.searchParams.has('order_id')
        )
          return json({ error: 'invalid intent request' }, 400)
        return await ledger.runner(action, {
          order_id: url.searchParams.get('order_id'),
        })
      }
      if (request.method !== 'POST' || url.search)
        return json({ error: 'invalid credit request' }, 400)
      if (action === 'wallet')
        return await ledger.wallet.publish(await body(request, MAX_LIST_BODY))
      return await ledger.runner(action, await body(request))
    }
    if (path === '/api/runner/reef-diagnostics' && deps.reef)
      return await deps.reef(db)
    const staffBox = STAFF_BOX.exec(path)
    if (staffBox) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await reportStaffBoxBuild(db, staffBox[1], await body(request))
    }
    const receipt = SUPPORT_RECEIPT.exec(path)
    if (receipt) {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      if (url.search) return json({ error: 'query not allowed' }, 400)
      return await supportReceipt(db, receipt[1] ?? null)
    }
    if (path === '/api/runner/orders') {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      return json({ orders: await openOrders(db), ...(await latch(db)) })
    }
    const claim = TRIAL_CLAIM.exec(path)
    if (claim) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      if (
        url.search ||
        !env.PAYG_TEST_SETTINGS ||
        !trialData(env) ||
        env.SANDBOX_ORDER ||
        env.SANDBOX_CHECKOUT_KEY ||
        env.SANDBOX_WEBHOOK_SECRET
      )
        return json({ error: 'not found' }, 404)
      return await claimPartial(
        db,
        claim[1],
        JSON.parse(env.PAYG_TEST_SETTINGS),
        await body(request, 4 * MAX_PROGRESS + MAX_BODY)
      )
    }
    const expiry = TRIAL_EXPIRY.exec(path)
    if (expiry) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      if (
        url.search ||
        !env.PAYG_TEST_SETTINGS ||
        !trialData(env) ||
        env.CONSOLE_WRITE_FREEZE === 'true' ||
        env.SANDBOX_ORDER ||
        env.SANDBOX_CHECKOUT_KEY ||
        env.SANDBOX_WEBHOOK_SECRET
      )
        return json({ error: 'not found' }, 404)
      const pin = JSON.parse(env.PAYG_TEST_SETTINGS)
      const { box, removal, candidate, expires } = await body(request)
      const now = Date.now()
      const id = new RegExp('^' + UUID + '$')
      if (
        pin.order !== expiry[1] ||
        pin.account !== installation.trialAccount ||
        typeof pin.uid !== 'string' ||
        !id.test(pin.uid) ||
        pin.uid === pin.order ||
        typeof candidate !== 'string' ||
        !/^[a-f0-9]{40}$/.test(candidate) ||
        candidate !== pin.candidate ||
        typeof box !== 'string' ||
        !BOX_ID.test(box) ||
        typeof removal !== 'string' ||
        !id.test(removal) ||
        removal === pin.uid ||
        removal === pin.order ||
        !Number.isSafeInteger(pin.start) ||
        !Number.isSafeInteger(pin.expires) ||
        expires !== pin.expires ||
        pin.expires > now ||
        pin.expires - pin.start < 2760000 ||
        pin.expires - pin.start > 3600000
      )
        return json({ error: 'not due' }, 409)
      // The timer is a service actor. It never records a buyer's request.
      // Only the independently stopped, matching hold can pass the gateway.
      await db
        .prepare(
          `INSERT INTO box_removals
        (id,account_id,box_id,order_id,requested_by,requested_at,updated_at)
        SELECT ?1,o.account_id,r.box_id,o.id,'target2-expiry',?2,?2
        FROM checkout_orders o JOIN runner_orders r ON r.order_id=o.id
        WHERE o.id=?3 AND o.account_id='${installation.trialAccount}' AND o.created_by=?4
        AND o.origin='prepaid-sandbox' AND o.request_livemode=0 AND o.sku='personal'
        AND o.price_id=?5 AND o.paid_at>=?6 AND o.paid_at<?7
        AND r.state='built' AND r.stage=9 AND r.box_id=?8 AND o.selection=?9
        AND NOT EXISTS(SELECT 1 FROM stripe_events WHERE order_id=o.id)
        ON CONFLICT(box_id) DO NOTHING`
        )
        .bind(
          removal,
          now,
          pin.order,
          pin.uid,
          pin.price,
          pin.start,
          pin.expires,
          box,
          JSON.stringify([
            candidate,
            pin.price,
            pin.usageProduct,
            pin.stripeAccount,
            pin.hourlyE8,
            pin.holdE8,
            pin.expires,
          ])
        )
        .run()
      const row = await db
        .prepare(
          `SELECT id,requested_by FROM box_removals WHERE order_id=? AND box_id=? AND account_id='${installation.trialAccount}'`
        )
        .bind(pin.order, box)
        .first<{ id: string; requested_by: string }>()
      if (row?.requested_by === pin.uid && row?.id !== removal)
        return json({ state: 'owner-requested' })
      if (row && (row.id !== removal || row.requested_by !== 'target2-expiry'))
        return json({ error: 'conflicting removal' }, 409)
      return json({ state: row ? 'recorded' : 'not-built' })
    }
    const funding = FUNDING.exec(path)
    if (funding) {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      if (url.search) return json({ error: 'query not allowed' }, 400)
      const references = await trialFrom(env)?.fundingReferences(funding[1])
      if (!references) return json({ error: 'not found' }, 404)
      return Response.json(references, {
        headers: { 'Cache-Control': 'private, no-store' },
      })
    }
    const health = HEALTH.exec(path)
    if (health) {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      const row = await db
        .prepare(
          `SELECT r.box_id FROM runner_orders r JOIN checkout_orders o ON r.order_id = o.id
         WHERE r.order_id = ? AND o.paid_at IS NOT NULL AND r.state = 'building' AND r.stage = 8`
        )
        .bind(health[1])
        .first<{ box_id: string | null }>()
      if (!row?.box_id || !BOX_ID.test(row.box_id))
        return json({ error: 'not found' }, 404)
      return json({
        box_id: row.box_id,
        checked_at: await gatewayCheck(env, row.box_id),
      })
    }
    const order = ORDER.exec(path)
    if (order) {
      if (request.method === 'GET') return await oneOrder(db, order[1])
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await reportOrder(db, order[1], await body(request))
    }
    const progress = PROGRESS.exec(path)
    if (progress) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await saveProgress(
        db,
        progress[1],
        await body(request, MAX_PROGRESS + MAX_BODY)
      )
    }
    if (path === '/api/runner/pg/backups') {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      if (!env.PG_BACKUPS) return json({ error: 'not found' }, 404)
      return json({ backups: await listBackups(env.PG_BACKUPS) })
    }
    if (path === '/api/runner/pg/restore') {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await restoreRoute(env, await body(request))
    }
    const pgMode = PG_ROUTES[path]
    if (pgMode) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await pgRoute(env, pgMode, await body(request))
    }
    if (path === '/api/runner/halt' || path === '/api/runner/halt/clear') {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await setHalt(db, path.endsWith('/clear'), await body(request))
    }
    const archive = ARCHIVE.exec(path)
    if (path === '/api/runner/archives' || archive) {
      if (archive && request.method === 'POST')
        return await reportArchive(db, archive[1], await body(request))
      if (!archive && request.method === 'GET')
        return json({ archives: await queuedArchives(db) })
      return json({ error: 'method not allowed' }, 405)
    }
    if (path === '/api/runner/removals') {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      const removals = await openRemovals(db)
      if (url.searchParams.get('reviews') !== 'due') return json({ removals })
      try {
        return json({ removals, reviews: await dueReviews(db) })
      } catch {
        return json({ removals, reviews: null })
      }
    }
    const removal = REMOVAL.exec(path)
    if (removal) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await reportRemoval(db, removal[1], await body(request))
    }
    if (path === '/api/runner/resizes') {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      return json({ resizes: await openResizes(db) })
    }
    const resize = RESIZE.exec(path)
    if (resize) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await reportResize(db, resize[1], await body(request))
    }
    if (path === '/api/runner/backups') {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      return json({ requests: await openBackups(db) })
    }
    const imp = IMPORT_GET.exec(path)
    if (imp) {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      return await importArchive(db, env.BOX_EXPORTS, imp[1])
    }
    const backup = BACKUP.exec(path)
    if (backup) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await reportBackup(
        db,
        env.BOX_EXPORTS,
        backup[1],
        // A devices read carries the box's list; other reports stay small.
        await body(request, MAX_DEVICE_REPORT + MAX_BODY)
      )
    }
    const upload = UPLOAD.exec(path)
    if (upload) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await startUpload(db, env.BOX_EXPORTS, upload[1])
    }
    const done = UPLOAD_DONE.exec(path)
    if (done) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await finishUpload(
        db,
        env.BOX_EXPORTS,
        done[1],
        await body(request, MAX_LIST_BODY * 16)
      )
    }
    const part = PART.exec(path)
    if (part) {
      if (request.method !== 'PUT')
        return json({ error: 'method not allowed' }, 405)
      return await putPart(
        db,
        env.BOX_EXPORTS,
        part[1],
        Number(part[2]),
        request
      )
    }
    const refused = BOX_REFUSED.exec(path)
    if (refused) {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      const rows = await refusals(db, refused[1])
      return json({ devices: rows.map((r) => r.device_id) })
    }
    const box = BOX_BACKUPS.exec(path)
    if (box) {
      if (request.method !== 'POST')
        return json({ error: 'method not allowed' }, 405)
      return await reportBox(db, box[1], await body(request, MAX_LIST_BODY))
    }
    return json({ error: 'not found' }, 404)
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400)
    throw e
  }
}

// Paid orders that name an account, a buyer and an agent name, and that the
// runner has not built. A staff adoption of a new account has no buyer until
// its Owner first visits: it is listed with buyer_uid null, so the box builds
// at once (24 Nov 2026: no invite accept before the box). The runner
// then asks Keycloak whether staff made the account for a named Owner email. A halted order stays, with its state: the runner
// resumes it once the operator removes the halt latch. The oldest first, halted
// orders last, so they never hide a new paid order behind the page size.
// subscription_id lets the runner ask Stripe again; paid is only a hint.
async function openOrders(db: ConsoleDb) {
  const rows = await db
    .prepare(
      `SELECT o.id AS order_id, o.account_id, o.created_by AS buyer_uid,
              o.sku, o.agent_name, o.paid_at, o.request_livemode, o.origin,
              (SELECT e.subscription_id FROM stripe_events e
                 WHERE e.order_id = o.id ORDER BY e.received_at LIMIT 1)
                AS subscription_id,
              r.state, r.stage, r.box_id, r.progress
         FROM checkout_orders o LEFT JOIN runner_orders r ON r.order_id = o.id
        WHERE o.paid_at IS NOT NULL AND o.account_id IS NOT NULL
          AND (o.created_by IS NOT NULL OR o.origin = 'staff-adoption')
          AND o.agent_name IS NOT NULL
          AND (r.state IS NULL OR r.state != 'built')
        ORDER BY r.state = 'halted', o.paid_at, o.id LIMIT ?`
    )
    .bind(PAGE)
    .all()
  return rows.results.map((r) => ({
    order_id: r.order_id,
    account_id: r.account_id,
    buyer_uid: r.buyer_uid ?? null,
    sku: r.sku,
    agent_name: r.agent_name,
    paid_at: r.paid_at,
    ...(r.request_livemode === 0 ? { sandbox: true } : {}),
    ...(r.origin === 'prepaid-sandbox'
      ? {
          funding:
            r.request_livemode === 0 && r.subscription_id == null
              ? 'prepaid'
              : 'invalid',
        }
      : { subscription_id: r.subscription_id ?? null }),
    runner:
      r.state === null || r.state === undefined
        ? null
        : { state: r.state, stage: r.stage, box_id: r.box_id ?? null },
    progress: r.progress ?? null,
  }))
}

// Box delete asks the runner has not finished, oldest first, halted ones
// last. Each names the box, its account, the Owner who asked and the order
// that built the box, with that order's subscription, so the runner asks
// Stripe and Keycloak again itself. Nothing here is the authority.

async function queuedArchives(db: ConsoleDb) {
  const { results } = await db
    .prepare(
      `
    SELECT a.id, a.account_id, a.box_id, a.order_id, a.state, a.backup_key,
           a.backup_sha256, a.source_server_id, a.requested_by, a.requested_at, a.restore_requested_by,
           a.retry_at, a.retry_by, a.cancel_by,
           EXISTS (SELECT 1 FROM box_removals d WHERE d.box_id = a.box_id) AS removal,
           EXISTS (SELECT 1 FROM box_resizes z WHERE z.box_id = a.box_id AND z.state <> 'resized') AS resize
      FROM box_archives a
     WHERE (a.state IN ('requested', 'verified', 'restoring')
            OR (a.state = 'archived' AND a.restore_requested_at IS NOT NULL))
       AND (a.blocked_at IS NULL OR a.retry_at > a.blocked_at)
     ORDER BY a.requested_at ASC, a.id ASC
  `
    )
    .all()
  return results
}

async function reportArchive(
  db: ConsoleDb,
  id: string,
  value: Record<string, unknown>
) {
  const row = await db
    .prepare(
      `
    SELECT box_id, state, backup_key, source_server_id, restore_requested_at, cancel_by FROM box_archives WHERE id = ?
  `
    )
    .bind(id)
    .first<{
      box_id: string
      state: string
      backup_key: string | null
      source_server_id: string | null
      restore_requested_at: number | null
      cancel_by: string | null
    }>()
  if (!row) return json({ error: 'not found' }, 404)
  if (
    value.from !== row.state ||
    row.state === 'restored' ||
    row.state === 'cancelled'
  )
    return json({ error: 'This archive has already advanced.' }, 409)
  const now = Date.now()
  let write
  if (value.effect === 'blocked') {
    const revision = value.retry_at ?? null
    if (
      revision !== null &&
      (typeof revision !== 'number' || !Number.isSafeInteger(revision))
    )
      throw new BadRequest('The archive request revision is invalid')
    write = db
      .prepare(
        `UPDATE box_archives SET blocked_at = ?1 WHERE id = ?2 AND state = ?3
          AND (retry_at = ?4 OR (retry_at IS NULL AND ?4 IS NULL))`
      )
      .bind(now, id, row.state, revision)
  } else if (
    value.effect === 'cancelled' &&
    row.cancel_by &&
    (row.state === 'requested' || row.state === 'verified') &&
    (value.point ?? null) === row.backup_key
  ) {
    write = db
      .prepare(
        "UPDATE box_archives SET state = 'cancelled', blocked_at = NULL WHERE id = ?1 AND state = ?2 AND cancel_by IS NOT NULL"
      )
      .bind(id, row.state)
  } else if (
    value.effect === 'verified' &&
    row.state === 'requested' &&
    !row.cancel_by
  ) {
    if (
      typeof value.point !== 'string' ||
      !POINT_KEY.test(value.point) ||
      typeof value.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(value.sha256) ||
      typeof value.source_server_id !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
        value.source_server_id
      )
    )
      throw new BadRequest(
        'The verified backup and its original server are required'
      )
    write = db
      .prepare(
        `UPDATE box_archives SET state = 'verified', backup_key = ?1, backup_sha256 = ?2,
                          source_server_id = ?3, blocked_at = NULL WHERE id = ?4 AND state = 'requested'`
      )
      .bind(value.point, value.sha256, value.source_server_id, id)
  } else {
    const next =
      row.state === 'verified'
        ? 'archived'
        : row.state === 'archived' && row.restore_requested_at != null
          ? 'restoring'
          : row.state === 'restoring'
            ? 'restored'
            : null
    if (
      !next ||
      next !== value.effect ||
      !row.backup_key ||
      value.point !== row.backup_key
    )
      return json(
        { error: 'The transition requires the original verified backup.' },
        409
      )
    write = db
      .prepare(
        `UPDATE box_archives SET state = ?1, blocked_at = NULL
                          WHERE id = ?2 AND state = ?3 AND backup_key = ?4`
      )
      .bind(next, id, row.state, row.backup_key)
  }
  const result = await write.run()
  return result.meta.changes
    ? json({ ok: true })
    : json({ error: 'This archive has already advanced.' }, 409)
}

async function openRemovals(db: ConsoleDb) {
  const rows = await db
    .prepare(
      `SELECT d.id, d.account_id, d.box_id, d.order_id, d.state, d.stage,
              d.requested_by, d.requested_at, o.sku, o.request_livemode, o.origin,
              (SELECT e.subscription_id FROM stripe_events e
                 WHERE e.order_id = d.order_id ORDER BY e.received_at LIMIT 1)
                AS subscription_id
         FROM box_removals d JOIN checkout_orders o ON o.id = d.order_id
        WHERE d.state IN ('requested', 'removing', 'halted')
        ORDER BY d.state = 'halted', d.requested_at, d.id LIMIT ?`
    )
    .bind(PAGE)
    .all()
  return rows.results.map((r) => ({
    removal_id: r.id,
    account_id: r.account_id,
    box_id: r.box_id,
    order_id: r.order_id,
    sku: r.sku,
    ...(r.request_livemode === 0 ? { sandbox: true } : {}),
    ...(r.origin === 'prepaid-sandbox'
      ? {
          funding:
            r.request_livemode === 0 && r.subscription_id == null
              ? 'prepaid'
              : 'invalid',
        }
      : { subscription_id: r.subscription_id ?? null }),
    requested_by: r.requested_by,
    requested_at: r.requested_at,
    state: r.state,
    stage: r.stage,
  }))
}

// Stage 8 records removal. Stage 9 records review delivery only. Neither
// endpoint can delete a backup or shorten the minimum retention period.
const retentionMs = 30 * 86400 * 1000
async function dueReviews(db: ConsoleDb) {
  const rows = await db
    .prepare(
      `SELECT id AS removal_id,order_id,account_id,box_id,updated_at AS removed_at FROM box_removals
 WHERE state='removed' AND stage=8 AND updated_at>0 AND updated_at<=? AND EXISTS (SELECT 1 FROM checkout_orders o WHERE o.id=box_removals.order_id
 AND o.account_id=box_removals.account_id AND o.account_id='${installation.trialAccount}' AND o.origin='prepaid-sandbox' AND o.request_livemode=0
 AND o.paid_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM stripe_events e WHERE e.order_id=o.id))
 ORDER BY updated_at,id`
    )
    .bind(Date.now() - retentionMs)
    .all()
  return rows.results
}

async function reportRemoval(
  db: ConsoleDb,
  id: string,
  value: Record<string, unknown>
): Promise<Response> {
  only(value, ['state', 'stage'])
  const { state, stage } = value
  if (
    typeof state !== 'string' ||
    !['removing', 'removed', 'halted'].includes(state)
  )
    throw new BadRequest('state is removing, removed or halted')
  if (
    typeof stage !== 'number' ||
    !Number.isInteger(stage) ||
    stage < 0 ||
    stage > 9
  )
    throw new BadRequest('stage is a whole number from 0 to 9')
  const row = await db
    .prepare('SELECT state FROM box_removals WHERE id = ?')
    .bind(id)
    .first<{ state: string }>()
  if (!row) return json({ error: 'not found' }, 404)
  if (row.state === 'removed' && state === 'removed' && stage === 9) {
    const result = await db
      .prepare(
        `UPDATE box_removals SET stage=9 WHERE id=? AND state='removed' AND stage=8 AND updated_at>0 AND updated_at<=? AND EXISTS (SELECT 1 FROM checkout_orders o WHERE o.id=box_removals.order_id
 AND o.account_id=box_removals.account_id AND o.account_id='${installation.trialAccount}' AND o.origin='prepaid-sandbox' AND o.request_livemode=0
 AND o.paid_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM stripe_events e WHERE e.order_id=o.id))`
      )
      .bind(id, Date.now() - retentionMs)
      .run()
    return result.meta.changes === 1
      ? json({ ok: true })
      : json({ error: 'No due review' }, 409)
  }
  if (!REMOVAL_MOVES[row.state]?.includes(state))
    return json({ error: `a ${row.state} removal cannot be ${state}` }, 409)
  await db
    .prepare(
      'UPDATE box_removals SET state = ?1, stage = ?2, updated_at = ?3 WHERE id = ?4 AND state = ?5'
    )
    .bind(state, stage, Date.now(), id, row.state)
    .run()
  return json({ ok: true })
}

// Box resize asks the runner has not finished, like openRemovals. Each
// names the box, the Owner who asked, the order that built the box with its
// subscription, and the size asked. The runner checks all of it again.
async function openResizes(db: ConsoleDb) {
  const rows = await db
    .prepare(
      `SELECT z.id, z.account_id, z.box_id, z.order_id, z.from_sku, z.to_sku,
              z.state, z.stage, z.requested_by, z.requested_at,
              (SELECT e.subscription_id FROM stripe_events e
                 WHERE e.order_id = z.order_id ORDER BY e.received_at LIMIT 1)
                AS subscription_id
         FROM box_resizes z
        WHERE z.state IN ('requested', 'resizing', 'halted')
        ORDER BY z.state = 'halted', z.requested_at, z.id LIMIT ?`
    )
    .bind(PAGE)
    .all()
  return rows.results.map((r) => ({
    resize_id: r.id,
    account_id: r.account_id,
    box_id: r.box_id,
    order_id: r.order_id,
    from_sku: r.from_sku,
    to_sku: r.to_sku,
    subscription_id: r.subscription_id ?? null,
    requested_by: r.requested_by,
    requested_at: r.requested_at,
    state: r.state,
    stage: r.stage,
  }))
}

async function reportResize(
  db: ConsoleDb,
  id: string,
  value: Record<string, unknown>
): Promise<Response> {
  only(value, ['state', 'stage'])
  const { state, stage } = value
  if (
    typeof state !== 'string' ||
    !['resizing', 'resized', 'halted'].includes(state)
  )
    throw new BadRequest('state is resizing, resized or halted')
  if (
    typeof stage !== 'number' ||
    !Number.isInteger(stage) ||
    stage < 0 ||
    stage > 9
  )
    throw new BadRequest('stage is a whole number from 0 to 9')
  const row = await db
    .prepare('SELECT state FROM box_resizes WHERE id = ?')
    .bind(id)
    .first<{ state: string }>()
  if (!row) return json({ error: 'not found' }, 404)
  if (!RESIZE_MOVES[row.state]?.includes(state))
    return json({ error: `a ${row.state} resize cannot be ${state}` }, 409)
  await db
    .prepare(
      'UPDATE box_resizes SET state = ?1, stage = ?2, updated_at = ?3 WHERE id = ?4 AND state = ?5'
    )
    .bind(state, stage, Date.now(), id, row.state)
    .run()
  return json({ ok: true })
}

// The halt latch and the count of halted orders: the runner reads both with
// the order list, so a rebuilt gateway stays halted, and the third halted
// order still sets the latch.
async function latch(db: ConsoleDb) {
  const [halt, halted] = await db.batch<{ tag?: string; n?: number }>([
    db.prepare('SELECT tag FROM runner_halt WHERE id = 1'),
    db.prepare(
      `SELECT COUNT(*) AS n FROM runner_orders WHERE state = 'halted'`
    ),
  ])
  return {
    halt: halt.results[0]?.tag ?? null,
    halted: halted.results[0]?.n ?? 0,
  }
}

// One order's row, built or not: a resume reads its progress even when the
// order list's page does not reach it.
async function oneOrder(db: ConsoleDb, orderId: string): Promise<Response> {
  const row = await db
    .prepare(
      `SELECT o.id AS order_id, r.state, r.stage, r.box_id, r.progress
         FROM checkout_orders o LEFT JOIN runner_orders r ON r.order_id = o.id
        WHERE o.id = ? AND o.paid_at IS NOT NULL`
    )
    .bind(orderId)
    .first<{
      order_id: string
      state: string | null
      stage: number | null
      box_id: string | null
      progress: string | null
    }>()
  if (!row) return json({ error: 'not found' }, 404)
  return json({
    order: {
      order_id: row.order_id,
      runner:
        row.state === null
          ? null
          : { state: row.state, stage: row.stage, box_id: row.box_id },
      progress: row.progress,
    },
  })
}

// The gateway independently verifies both signatures and the retirement
// approval. This compare-and-set is only a single-dispatch fence. Never
// acknowledge a replay as permission to send another provider request.
async function claimPartial(
  db: ConsoleDb,
  id: string,
  pin: Record<string, unknown>,
  value: Record<string, unknown>
) {
  only(value, ['previous', 'next'])
  const { previous, next } = value
  if (
    typeof previous !== 'string' ||
    typeof next !== 'string' ||
    previous.length > MAX_PROGRESS ||
    next.length + TRIAL_PREFIX.length > MAX_PROGRESS
  )
    throw new BadRequest('invalid claim')
  const parse = (text: string) => {
    try {
      return JSON.parse(text)
    } catch {
      throw new BadRequest('invalid progress')
    }
  }
  const before = parse(previous),
    after = parse(next)
  const data = before?.data,
    dispatch = after?.data?.trial_dispatch
  const now = Date.now()
  const uuid = new RegExp('^' + UUID + '$')
  const sha = /^[a-f0-9]{40}$/
  if (
    pin.account !== installation.trialAccount ||
    pin.order !== id ||
    typeof pin.uid !== 'string' ||
    !uuid.test(pin.uid) ||
    typeof pin.candidate !== 'string' ||
    !sha.test(pin.candidate) ||
    typeof pin.start !== 'number' ||
    typeof pin.expires !== 'number' ||
    !Number.isSafeInteger(pin.start) ||
    !Number.isSafeInteger(pin.expires) ||
    pin.start > now ||
    pin.expires - pin.start < 2760000 ||
    pin.expires - pin.start > 3600000 ||
    data?.order?.order_id !== id ||
    data.order.buyer_uid !== pin.uid ||
    data.order.account_id !== pin.account ||
    data.order.livemode !== false ||
    data.order.sku !== 'personal' ||
    data.box !== installation.trialAccount ||
    data.build !== 'standard' ||
    data.cut !== pin.candidate ||
    data.test_candidate !== pin.candidate ||
    typeof data.trial_hold !== 'string' ||
    !uuid.test(data.trial_hold) ||
    [id, pin.uid].includes(data.trial_hold) ||
    'test_subscription' in data ||
    'trial_dispatch' in data ||
    !Number.isInteger(data.stage) ||
    data.stage < 4 ||
    data.stage >= 9 ||
    (data.done === undefined
      ? data.stage !== 4
      : !Array.isArray(data.done) || data.done.includes(9)) ||
    (now < pin.expires && data.halted !== true) ||
    !dispatch ||
    typeof dispatch.provider_id !== 'string' ||
    !/^[1-9][0-9]{0,19}$/.test(dispatch.provider_id) ||
    typeof dispatch.retired_commit !== 'string' ||
    !sha.test(dispatch.retired_commit) ||
    dispatch.removal_id !== data.trial_hold ||
    !/^[a-f0-9]{64}$/.test(after.mac) ||
    after.v !== before.v ||
    JSON.stringify({ ...after.data, trial_dispatch: undefined }) !==
      JSON.stringify(data)
  )
    return json({ error: 'claim mismatch' }, 409)
  const result = await db
    .prepare(
      `UPDATE runner_orders SET state='halted',progress=?1,updated_at=?2
    WHERE order_id=?3 AND box_id='${installation.trialAccount}' AND progress=?4 AND stage BETWEEN 3 AND 8
    AND (state='halted' OR (state='building' AND CAST(?2 AS BIGINT)>=CAST(?7 AS BIGINT)))
    AND NOT EXISTS(SELECT 1 FROM runner_halt WHERE id=1)
    AND NOT EXISTS(SELECT 1 FROM box_removals WHERE box_id='${installation.trialAccount}' OR order_id=?3)
    AND NOT EXISTS(SELECT 1 FROM stripe_events WHERE order_id=?3)
    AND EXISTS(SELECT 1 FROM checkout_orders WHERE id=?3 AND account_id='${installation.trialAccount}'
      AND created_by=?5 AND sku='personal' AND origin='prepaid-sandbox'
      AND request_livemode=0 AND paid_at>=?6 AND paid_at<?7 AND selection=?8 AND price_id=?9)`
    )
    .bind(
      TRIAL_PREFIX + next,
      now,
      id,
      previous,
      pin.uid,
      pin.start,
      pin.expires,
      JSON.stringify([
        pin.candidate,
        pin.price,
        pin.usageProduct,
        pin.stripeAccount,
        pin.hourlyE8,
        pin.holdE8,
        pin.expires,
      ]),
      pin.price
    )
    .run()
  return result.meta.changes === 1
    ? json({ state: 'claimed' })
    : json({ error: 'claim unavailable' }, 409)
}

// The runner's signed progress of one order it has started (a runner_orders
// row). A built order keeps the progress it had: no change after built.
async function saveProgress(
  db: ConsoleDb,
  orderId: string,
  value: Record<string, unknown>
): Promise<Response> {
  only(value, ['progress'])
  const { progress } = value
  if (
    typeof progress !== 'string' ||
    progress.length === 0 ||
    progress.startsWith(TRIAL_PREFIX) ||
    progress.length > MAX_PROGRESS
  )
    throw new BadRequest('progress is one signed value')
  const done = await db
    .prepare(
      `UPDATE runner_orders SET progress = ?2, updated_at = ?3
        WHERE order_id = ?1 AND state != 'built' AND substr(coalesce(progress,''),1,16) <> 'target2-claimed:'`
    )
    .bind(orderId, progress, Date.now())
    .run()
  if (!done.meta.changes)
    return json({ error: 'no started order that is not built' }, 404)
  return json({ order_id: orderId })
}

// Set the halt latch (the first stop stays: a newer tag does not replace
// it), or clear it only when the same tag is named (a reviewed resume).
async function setHalt(
  db: ConsoleDb,
  clear: boolean,
  value: Record<string, unknown>
): Promise<Response> {
  only(value, ['tag'])
  const { tag } = value
  if (!HALT_TAGS.includes(tag as (typeof HALT_TAGS)[number]))
    throw new BadRequest('tag is console, orders or manual')
  if (clear)
    await db
      .prepare('DELETE FROM runner_halt WHERE id = 1 AND tag = ?')
      .bind(tag)
      .run()
  else
    await db
      .prepare(
        'INSERT INTO runner_halt (id, tag, at) VALUES (1, ?, ?) ON CONFLICT DO NOTHING'
      )
      .bind(tag, Date.now())
      .run()
  return json(await latch(db))
}

// The runner's report on one order. A built order stays built: only the
// same built report again is accepted (a retry after a lost answer), so a
// replay cannot undo what the console shows.
async function reportOrder(
  db: ConsoleDb,
  orderId: string,
  value: Record<string, unknown>
): Promise<Response> {
  only(value, ['state', 'stage', 'box_id'])
  const { state, stage } = value
  const boxId = value.box_id ?? null
  if (!STATES.includes(state as (typeof STATES)[number]))
    throw new BadRequest('state is building, built or halted')
  if (
    typeof stage !== 'number' ||
    !Number.isInteger(stage) ||
    stage < 0 ||
    stage > 9
  )
    throw new BadRequest('stage is a whole number from 0 to 9')
  if (boxId !== null && (typeof boxId !== 'string' || !BOX_ID.test(boxId)))
    throw new BadRequest('invalid box id')
  if (state === 'built' && (boxId === null || stage !== 9))
    throw new BadRequest('a built order names its box at stage 9')
  const paid = await db
    .prepare(
      `SELECT id FROM checkout_orders WHERE id = ? AND paid_at IS NOT NULL
         AND account_id IS NOT NULL
         AND (created_by IS NOT NULL OR origin = 'staff-adoption')
         AND agent_name IS NOT NULL`
    )
    .bind(orderId)
    .first()
  if (!paid) return json({ error: 'not found' }, 404)
  const now = Date.now()
  const done = await db
    .prepare(
      `INSERT INTO runner_orders (order_id, state, stage, box_id, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(order_id) DO UPDATE SET
         state = ?2, stage = ?3, box_id = COALESCE(?4, runner_orders.box_id), updated_at = ?5
       WHERE substr(coalesce(runner_orders.progress,''),1,16) <> 'target2-claimed:'
         AND (runner_orders.state != 'built'
              OR (?2 = 'built' AND runner_orders.box_id = ?4))
         AND (runner_orders.box_id IS NULL OR ?4 IS NULL OR runner_orders.box_id = ?4)`
    )
    .bind(orderId, state, stage, boxId, now)
    .run()
  if (!done.meta.changes)
    return json({ error: 'the order is built, or names another box' }, 409)
  return json({ order_id: orderId, state, stage, box_id: boxId })
}

// Backup asks the runner has not finished, oldest first. A running ask
// stays listed, so a runner that died mid-job finds it again; the job on
// the box is safe to run twice (a restore keeps its own safety backup).
async function openBackups(db: ConsoleDb) {
  const rows = await db
    .prepare(
      `SELECT id, account_id, box_id, kind, point, state, requested_at
         FROM backup_requests WHERE state IN ('queued', 'running')
        ORDER BY requested_at, id LIMIT ?`
    )
    .bind(PAGE)
    .all()
  return rows.results.map((r) => ({
    id: r.id,
    account_id: r.account_id,
    box_id: r.box_id,
    kind: r.kind,
    point: r.point ?? null,
    state: r.state,
    requested_at: r.requested_at,
  }))
}

// queued -> running -> done or failed. A finished ask stays finished: only
// the same report again is accepted (a retry after a lost answer).
async function reportBackup(
  db: ConsoleDb,
  exports: R2Bucket | undefined,
  id: string,
  value: Record<string, unknown>
): Promise<Response> {
  only(value, ['state', 'object', 'report'])
  const { state } = value
  const object = value.object ?? null
  const report = value.report ?? null
  if (state !== 'running' && state !== 'done' && state !== 'failed')
    throw new BadRequest('state is running, done or failed')
  const row = await db
    .prepare(
      'SELECT box_id, kind, state, object, report FROM backup_requests WHERE id = ?'
    )
    .bind(id)
    .first<{
      box_id: string
      kind: string
      state: string
      object: string | null
      report: string | null
    }>()
  if (!row) return json({ error: 'not found' }, 404)
  let reportText: string | null = null
  // Every device job ends with the box's list (platform-backup-runner).
  const listing = (DEVICE_KINDS as readonly string[]).includes(row.kind)
  if (listing && report !== null) {
    // The devices read: the box's requests and paired computers, checked.
    const list = state !== 'running' ? deviceReport(report) : null
    if (!list) throw new BadRequest("report is the finished devices job's list")
    reportText = JSON.stringify(list)
    if (reportText.length > MAX_DEVICE_REPORT)
      throw new BadRequest('the devices list is too long')
  } else if (report !== null) {
    reportText = JSON.stringify(report)
    if (
      row.kind !== 'import' ||
      state === 'running' ||
      typeof report !== 'object' ||
      Array.isArray(report) ||
      reportText.length > MAX_REPORT
    )
      throw new BadRequest("report is the finished import job's report")
  }
  if (listing) {
    if (object !== null) throw new BadRequest('a devices read names no object')
    if (row.kind === 'devices' && state === 'done' && reportText === null)
      throw new BadRequest('a done devices read gives its list')
    const finished = row.state === 'done' || row.state === 'failed'
    if (finished) {
      if (row.state === state) return json({ id, state })
      return json({ error: 'the ask is finished' }, 409)
    }
    await db
      .prepare(
        'UPDATE backup_requests SET state = ?, report = ?, updated_at = ? WHERE id = ?'
      )
      .bind(state, reportText, Date.now(), id)
      .run()
    return json({ id, state })
  }
  if (row.kind === 'import') {
    if (object !== null) throw new BadRequest('an import names no object')
    const finished = row.state === 'done' || row.state === 'failed'
    if (finished) {
      if (row.state === state) return json({ id, state })
      return json({ error: 'the ask is finished' }, 409)
    }
    if (row.state !== 'queued' && row.state !== 'running')
      return json({ error: 'the upload is not finished' }, 409)
    await db
      .prepare(
        'UPDATE backup_requests SET state = ?, report = ?, updated_at = ? WHERE id = ?'
      )
      .bind(state, reportText, Date.now(), id)
      .run()
    // The upload holds the person's agent data: it goes once the job ends.
    if (state !== 'running' && row.object) await exports?.delete(row.object)
    return json({ id, state })
  }
  if (object !== null) {
    if (
      row.kind !== 'export' ||
      state !== 'done' ||
      typeof object !== 'string' ||
      !EXPORT_OBJECT.test(object) ||
      !object.startsWith(`exports/${row.box_id}/${id}`)
    )
      throw new BadRequest(
        'object is the export archive of this ask, when done'
      )
  } else if (row.kind === 'export' && state === 'done')
    throw new BadRequest('a done export names its archive')
  const finished = row.state === 'done' || row.state === 'failed'
  // A done export's archive must be in the bucket.
  if (!finished && typeof object === 'string' && !(await exports?.head(object)))
    throw new BadRequest('the archive is not in the export bucket')
  if (finished) {
    if (row.state === state && row.object === object) return json({ id, state })
    return json({ error: 'the ask is finished' }, 409)
  }
  await db
    .prepare(
      'UPDATE backup_requests SET state = ?, object = ?, updated_at = ? WHERE id = ?'
    )
    .bind(state, object, Date.now(), id)
    .run()
  return json({ id, state })
}

// The uploaded archive of a running import ask, for the runner to take to
// the box (routes/backups.ts writes imports/<box>/<request id>.tar.gz).
async function importArchive(
  db: ConsoleDb,
  exports: R2Bucket | undefined,
  id: string
): Promise<Response> {
  if (!exports) return json({ error: 'not found' }, 404)
  const row = await db
    .prepare(
      'SELECT box_id, kind, state, object FROM backup_requests WHERE id = ?'
    )
    .bind(id)
    .first<{ box_id: string; kind: string; state: string; object: string }>()
  if (!row || row.kind !== 'import') return json({ error: 'not found' }, 404)
  if (row.state !== 'running')
    return json({ error: 'report the import running first' }, 409)
  if (row.object !== `imports/${row.box_id}/${id}.tar.gz`)
    return json({ error: 'not found' }, 404)
  const file = await exports.get(row.object)
  if (!file) return json({ error: 'not found' }, 404)
  return new Response(file.body, {
    headers: {
      'content-type': 'application/gzip',
      'content-length': String(file.size),
      'cache-control': 'no-store',
    },
  })
}

// What the runner saw on a box: schedule on or off, and its backups.
async function reportBox(
  db: ConsoleDb,
  boxId: string,
  value: Record<string, unknown>
): Promise<Response> {
  only(value, ['state', 'points'])
  if (value.state !== 'on' && value.state !== 'off')
    throw new BadRequest('state is on or off')
  const list = value.points
  if (!Array.isArray(list) || list.length > MAX_POINTS)
    throw new BadRequest(`points is a list of at most ${MAX_POINTS}`)
  const points = list.map((p) => {
    if (typeof p !== 'object' || p === null || Array.isArray(p))
      throw new BadRequest('a point is {id, at, kind}')
    const { id, at, kind } = p as Record<string, unknown>
    if (
      Object.keys(p).some((k) => !['id', 'at', 'kind'].includes(k)) ||
      typeof id !== 'string' ||
      !POINT_KEY.test(id) ||
      typeof at !== 'string' ||
      Number.isNaN(Date.parse(at)) ||
      !POINT_KINDS.includes(kind as (typeof POINT_KINDS)[number])
    )
      throw new BadRequest('a point is {id, at, kind}')
    return { id, at, kind }
  })
  await db
    .prepare(
      `INSERT INTO box_backups (box_id, state, points, reported_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(box_id) DO UPDATE SET state = ?2, points = ?3, reported_at = ?4`
    )
    .bind(boxId, value.state, JSON.stringify(points), Date.now())
    .run()
  return json({ box_id: boxId, state: value.state, points: points.length })
}

// An export upload belongs to one running export ask. Its object name is
// fixed by the ask: exports/<box>/<request id>.tar.gz.
async function exportAsk(db: ConsoleDb, id: string) {
  const row = await db
    .prepare('SELECT box_id, kind, state FROM backup_requests WHERE id = ?')
    .bind(id)
    .first<{ box_id: string; kind: string; state: string }>()
  if (!row || row.kind !== 'export') throw new BadRequest('not an export ask')
  if (row.state !== 'running')
    throw new BadRequest('report the export running first')
  return `exports/${row.box_id}/${id}.tar.gz`
}

async function startUpload(
  db: ConsoleDb,
  exports: R2Bucket | undefined,
  id: string
): Promise<Response> {
  if (!exports) return json({ error: 'not found' }, 404)
  const key = await exportAsk(db, id)
  const upload = await exports.createMultipartUpload(key, {
    httpMetadata: { contentType: 'application/gzip' },
  })
  return json({ upload: upload.uploadId, part_bytes: PART_BYTES })
}

async function putPart(
  db: ConsoleDb,
  exports: R2Bucket | undefined,
  id: string,
  n: number,
  request: Request
): Promise<Response> {
  if (!exports) return json({ error: 'not found' }, 404)
  const uploadId = new URL(request.url).searchParams.get('upload') ?? ''
  const length = Number(request.headers.get('content-length') ?? 'NaN')
  if (n < 1 || n > MAX_PARTS) throw new BadRequest('part is 1 to 10000')
  if (!uploadId || uploadId.length > 1024)
    throw new BadRequest('name the upload')
  if (!Number.isInteger(length) || length < 1 || length > PART_BYTES)
    throw new BadRequest('a part is 1 byte to 32 MiB')
  const key = await exportAsk(db, id)
  const bytes = await request.arrayBuffer()
  if (bytes.byteLength !== length) throw new BadRequest('send the whole part')
  const part = await exports
    .resumeMultipartUpload(key, uploadId)
    .uploadPart(n, bytes)
  return json({ part: part.partNumber, etag: part.etag })
}

async function finishUpload(
  db: ConsoleDb,
  exports: R2Bucket | undefined,
  id: string,
  value: Record<string, unknown>
): Promise<Response> {
  if (!exports) return json({ error: 'not found' }, 404)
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
  const key = await exportAsk(db, id)
  await exports.resumeMultipartUpload(key, upload).complete(list)
  return json({ object: key })
}

const PG_ROUTES: Record<string, 'setup' | 'copy' | 'copy-back'> = {
  '/api/runner/pg/setup': 'setup',
  '/api/runner/pg/copy': 'copy',
  '/api/runner/pg/copy-back': 'copy-back',
}

// The move to Postgres (pg/setup.ts). Only while tofu/console binds
// CONSOLE_PG_ADMIN; otherwise the routes do not exist.
async function pgRoute(
  env: RunnerEnv,
  mode: 'setup' | 'copy' | 'copy-back',
  value: Record<string, unknown>
): Promise<Response> {
  const pg = pgSetupData(env)
  if (!pg) return json({ error: 'not found' }, 404)
  only(value, mode === 'setup' ? [] : ['write'])
  if (mode === 'setup') return json(await setup(pg.admin, pg.passwords))
  if (value.write !== undefined && typeof value.write !== 'boolean')
    throw new BadRequest('write is true or false')
  if (!pg.d1) return json({ error: 'no D1 database to copy' }, 409)
  try {
    return json(
      await (mode === 'copy' ? copy : copyBack)(pg.admin, pg.d1, {
        write: value.write === true,
        onPostgres: pg.onPostgres,
        frozen: pg.frozen,
      })
    )
  } catch (e) {
    if (e instanceof CopyRefused) return json({ error: e.message }, 409)
    throw e
  }
}

const BACKUP_NAME = /^console\/[0-9/]{10}\/[0-9]{8}T[0-9]{6}Z\.acpg$/

// A nightly copy into Postgres (pg/backup.ts restore). write false is the
// restore test, as the system scope, whenever the copy is on. write true
// loads an empty database: it needs the admin pool and the write freeze.
async function restoreRoute(
  env: RunnerEnv,
  value: Record<string, unknown>
): Promise<Response> {
  only(value, ['write', 'object'])
  if (value.write !== undefined && typeof value.write !== 'boolean')
    throw new BadRequest('write is true or false')
  if (
    value.object !== undefined &&
    (typeof value.object !== 'string' || !BACKUP_NAME.test(value.object))
  )
    throw new BadRequest('object is a backup name from pg/backups')
  const write = value.write === true
  const backup = pgBackupData(env)
  const pg = write ? pgSetupData(env) : undefined
  if (!env.PG_BACKUPS || !env.PG_BACKUP_KEY || (write ? !pg : !backup))
    return json({ error: 'not found' }, 404)
  try {
    // Nothing else may write while the copy goes in (as pg-copy).
    if (write && !pg!.frozen)
      throw new CopyRefused(
        'restore writes only during the write freeze (tofu/console console_write_freeze)'
      )
    const { object, dumped } = await fetchBackup(
      env.PG_BACKUPS,
      env.PG_BACKUP_KEY,
      value.object as string | undefined
    )
    return json(
      await restore(
        write ? { admin: pg!.admin } : { system: backup!.system },
        object,
        dumped,
        { write }
      )
    )
  } catch (e) {
    if (e instanceof CopyRefused || e instanceof BackupRefused)
      return json({ error: e.message }, 409)
    throw e
  }
}
