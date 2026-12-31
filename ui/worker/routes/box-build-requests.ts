import { HttpError } from '../authz'
import type { ConsoleDb } from '../db'
import { authorizeStaff } from '../staff'
import { json, type Route } from './context'

const PATH = '/api/staff/box-build-requests'
const FIELDS = 'id, account, recipient, agent_name, requested_by, requested_at'
const REQUESTS = `SELECT ${FIELDS}, box_id, status FROM staff_box_build_requests
  LEFT JOIN staff_box_build_results ON request_id = id`
type BuildStatus = 'building' | 'needs_attention' | 'ready'

type BuildRequest = {
  id: string
  account: string
  recipient: string
  agent_name: string
  requested_by: string
  box_id: string | null
  status: BuildStatus | null
  requested_at: number
}

function display(row: BuildRequest) {
  return {
    ...row,
    status: row.status ?? 'awaiting_review',
    plan: 'g6-standard-2',
  }
}
const ACCOUNT = /^c[0-9a-hjkmnp-tv-z]{5}$/
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$/

// Intake cannot approve a plan or select a provider slot.
export const handleBoxBuildRequests: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  if (path !== PATH) return null
  if (!ctx.dir || !ctx.staffAccount || !ctx.data)
    return json({ error: 'not found' }, 404)
  await authorizeStaff(
    ctx.dir,
    ctx.staffAccount,
    ctx.identity,
    request.method === 'GET'
      ? 'staff.boxes.requests.read'
      : 'staff.boxes.requests.create'
  )
  if (request.method !== 'GET' && request.method !== 'POST')
    return json({ error: 'method not allowed' }, 405)

  const db = ctx.data.system()
  if (request.method === 'GET') {
    const rows = await db
      .prepare(`${REQUESTS} ORDER BY requested_at DESC, id DESC LIMIT 25`)
      .all<BuildRequest>()
    return json({ requests: rows.results.map(display) })
  }

  const input: unknown = await request.json().catch(() => null)
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) => !['id', 'account', 'recipient', 'agent_name'].includes(key)
    )
  )
    throw new HttpError(
      400,
      'Send only the request ID, account, owner ID and agent name'
    )
  const { id, account, recipient, agent_name } = input as Record<
    string,
    unknown
  >
  if (
    typeof id !== 'string' ||
    !REQUEST_ID.test(id) ||
    typeof account !== 'string' ||
    !ACCOUNT.test(account) ||
    typeof recipient !== 'string' ||
    !UID.test(recipient) ||
    typeof agent_name !== 'string' ||
    !NAME.test(agent_name.trim())
  )
    throw new HttpError(
      400,
      'Give a request UUID, an account ID, an owner UUID and an agent name (1 to 40 letters, digits, spaces or dashes; start and end with a letter or digit)'
    )
  if (!(await ctx.dir.account(account)))
    throw new HttpError(404, 'No such account')
  if ((await ctx.dir.roleOf(account, recipient)) !== 'owner')
    return json({ error: 'The recipient is not an owner of this account' }, 409)

  const actor = ctx.identity.uid
  const name = agent_name.trim()
  const inserted = await db
    .prepare(
      `INSERT INTO staff_box_build_requests (${FIELDS}) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT (id) DO NOTHING`
    )
    .bind(id, account, recipient, name, actor, Date.now())
    .run()
  const row = await db
    .prepare(`${REQUESTS} WHERE id = ?`)
    .bind(id)
    .first<BuildRequest>()
  if (
    !row ||
    row.account !== account ||
    row.recipient !== recipient ||
    row.agent_name !== name ||
    row.requested_by !== actor
  )
    return json({ error: 'Request ID is already in use' }, 409)
  return json(display(row), inserted.meta.changes ? 201 : 200)
}

const REQUEST_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const BOX = /^b[0-9a-hjkmnp-tv-z]{5}$/

// A verified runner must name an existing request and its account. This
// lookup cannot reserve a slot, choose a plan or authorize provider work.
export async function readStaffBoxBuild(
  db: ConsoleDb,
  id: string,
  account: string
) {
  if (!REQUEST_ID.test(id) || !ACCOUNT.test(account))
    return json({ error: 'not found' }, 404)
  const row = await db
    .prepare(
      `SELECT id, account, recipient, agent_name, box_id
       FROM staff_box_build_requests
       LEFT JOIN staff_box_build_results ON request_id = id
       WHERE id = ? AND account = ?`
    )
    .bind(id, account)
    .first<
      Pick<
        BuildRequest,
        'id' | 'account' | 'recipient' | 'agent_name' | 'box_id'
      >
    >()
  if (!row) return json({ error: 'not found' }, 404)
  return json(row)
}

// Only the authenticated runner can bind a slot or report progress. This
// record is not spend authority; the gateway verifies reviewed source and
// current ownership and holds its own durable provider-write reservation.
export async function reportStaffBoxBuild(
  db: ConsoleDb,
  id: string,
  input: unknown
) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== 5
  )
    return json({ error: 'invalid build report' }, 400)
  const { account, recipient, agent_name, box_id, status } = input as Record<
    string,
    unknown
  >
  if (
    typeof account !== 'string' ||
    !ACCOUNT.test(account) ||
    typeof recipient !== 'string' ||
    !UID.test(recipient) ||
    typeof agent_name !== 'string' ||
    !NAME.test(agent_name) ||
    typeof box_id !== 'string' ||
    !BOX.test(box_id) ||
    (status !== 'building' &&
      status !== 'ready' &&
      status !== 'needs_attention')
  )
    return json({ error: 'invalid build report' }, 400)
  if (status === 'building') {
    await db
      .prepare(
        `INSERT INTO staff_box_build_results (request_id, box_id, status)
       SELECT id, ?, 'building' FROM staff_box_build_requests
        WHERE id = ? AND account = ? AND recipient = ? AND agent_name = ?
       ON CONFLICT DO NOTHING`
      )
      .bind(box_id, id, account, recipient, agent_name)
      .run()
  }
  // The binding cannot change, even if two reviewed candidates race. The
  // exact same binding can resume, but readiness never moves backwards.
  const row = await db
    .prepare(
      `${REQUESTS} WHERE id = ? AND account = ? AND recipient = ? AND agent_name = ? AND box_id = ?`
    )
    .bind(id, account, recipient, agent_name, box_id)
    .first<BuildRequest>()
  if (!row) return json({ error: 'request or slot does not match' }, 409)
  await db
    .prepare(
      `UPDATE staff_box_build_results SET status = ?
      WHERE request_id = ? AND box_id = ? AND status <> 'ready'`
    )
    .bind(status, id, box_id)
    .run()
  return json({ recorded: true })
}
