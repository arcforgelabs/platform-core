// Account model, Part 3 (many boxes): the account's boxes and each box's
// user list (customers/README.md, version 2).
//
//   GET    /api/accounts/:id/boxes
//   PUT    /api/accounts/:id/boxes/:boxId/users/:uid   {level}
//   DELETE /api/accounts/:id/boxes/:boxId/users/:uid
//   PUT    /api/accounts/:id/boxes/:boxId/blocked/:uid
//   DELETE /api/accounts/:id/boxes/:boxId/blocked/:uid
//
// The box list comes from the KV list that tofu/console writes from the
// customer files. The user list is the box's two Keycloak Organization
// groups; the gateway job copies it into OpenClaw's allowUsers on the box
// (platform-customer-gateway users <box id>). A change here is live on the
// box only after that job runs, so the answer says applied: false.
//
// A box's no-access list (blocked) is a third group. For a person on it the
// box is gone: no list shows it and every box route answers 404. A block
// also takes the person off the box's user list, and an add to the user
// list refuses a blocked person.
import { readAgentNames } from '../agent-appearance'
import { audit } from '../audit'
import {
  authorize,
  authorizeBox,
  blockedPath,
  HttpError,
  mayBlock,
} from '../authz'
import { parseClaws, type ClawRecord } from '../claws'
import {
  ConflictError,
  type AccountsDirectory,
  type BoxLevel,
  type BoxUser,
} from '../keycloak'
import { json, type Route, type RouteContext } from './context'

const ACCOUNT = '(c[0-9a-hjkmnp-tv-z]{5})'
const BOX = '([bc][0-9a-hjkmnp-tv-z]{5})'
const UID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'
const LIST = new RegExp(`^/api/accounts/${ACCOUNT}/boxes$`)
const USER = new RegExp(
  `^/api/accounts/${ACCOUNT}/boxes/${BOX}/(users|blocked)/${UID}$`
)
const LEVELS: readonly BoxLevel[] = ['operate', 'administer']

export type Box = {
  id: string
  label: string
  url: string
  status?: string
  // Owners and Admins only: who may use the box, and who may not.
  users?: BoxUser[]
  blocked?: string[]
}

// The account's boxes from the KV list. Only records that name this account:
// a version 1 email_code record has no account and is never listed here.
async function accountBoxes(
  ctx: RouteContext,
  accountId: string
): Promise<ClawRecord[]> {
  const records = parseClaws(await ctx.claws.get('claws'))
  return records
    .filter((r) => r.account === accountId)
    .sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name))
}

// The Arc Forge sign-in boxes a person is on, in every account they belong
// to: the home page lists them with the email_code claws (index.ts).
export async function boxesOn(
  dir: AccountsDirectory,
  uid: string,
  records: ClawRecord[]
): Promise<ClawRecord[]> {
  const accounts = new Set((await dir.accountsOf(uid)).map((a) => a.id))
  const mine = records.filter((r) => r.account && accounts.has(r.account))
  const lists = await Promise.all(
    mine.map((r) => dir.boxUsers(r.account!, r.name))
  )
  const on = mine.filter((_, i) => lists[i].some((u) => u.uid === uid))
  const blocked = await Promise.all(
    on.map((r) => dir.inGroup(r.account!, uid, blockedPath(r.name)))
  )
  return on.filter((_, i) => !blocked[i])
}

function view(r: ClawRecord, users?: BoxUser[], blocked?: string[]): Box {
  return {
    id: r.name,
    label: r.label || r.name,
    url: `https://${r.hostname}/`,
    ...(r.status ? { status: r.status } : {}),
    ...(users ? { users } : {}),
    ...(blocked ? { blocked } : {}),
  }
}

async function readLevel(request: Request): Promise<BoxLevel> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    throw new BadRequest('send {"level": "operate" | "administer"}')
  }
  const level = (body as { level?: unknown } | null)?.level
  if (
    typeof body !== 'object' ||
    body === null ||
    Object.keys(body).some((k) => k !== 'level') ||
    !LEVELS.includes(level as BoxLevel)
  )
    throw new BadRequest('send {"level": "operate" | "administer"}')
  return level as BoxLevel
}

class BadRequest extends Error {}

// A hint for the gateway job; it re-reads Keycloak and never trusts this.
export async function queueUsers(
  ctx: RouteContext,
  accountId: string,
  boxId: string
) {
  await ctx.queue?.send({
    schema_version: 1,
    source: 'console',
    kind: 'box.users',
    account_id: accountId,
    box_id: boxId,
    request_id: crypto.randomUUID(),
  })
}

export const handleBoxes: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  const list = LIST.exec(path)
  const user = list ? null : USER.exec(path)
  if (!list && !user) return null
  // Fail closed until the Keycloak bindings exist (index.ts, foundation).
  if (!ctx.dir) return json({ error: 'not connected' }, 404)
  const dir = ctx.dir

  try {
    if (list) {
      if (request.method !== 'GET')
        return json({ error: 'method not allowed' }, 405)
      const accountId = list[1]
      const role = await authorize(dir, ctx.identity, accountId, 'boxes.read')
      const records = await accountBoxes(ctx, accountId)
      const db = await ctx.data?.forAccount(accountId)
      const [lists, blocked, names] = await Promise.all([
        Promise.all(records.map((r) => dir.boxUsers(accountId, r.name))),
        Promise.all(
          records.map((r) => dir.groupMemberIds(accountId, blockedPath(r.name)))
        ),
        db
          ? readAgentNames(
              db,
              records.map((r) => r.name),
              Boolean(ctx.connectorEnabled)
            )
          : undefined,
      ])
      const me = ctx.identity.uid
      // A box the caller is blocked from is gone for them, at any role.
      const open = records
        .map((r, i) => ({
          r: { ...r, label: names?.get(r.name)?.label ?? r.label },
          users: lists[i],
          blocked: blocked[i],
        }))
        .filter((b) => role === 'owner' || !b.blocked.includes(me!))
        .sort((a, b) =>
          (a.r.label || a.r.name).localeCompare(b.r.label || b.r.name)
        )
      if (role === 'owner' || role === 'admin')
        return json({
          boxes: open.map((b) => view(b.r, b.users, b.blocked)),
        })
      // A User sees only the boxes they are on, and no one else's address.
      return json({
        boxes: open
          .filter((b) => b.users.some((u) => u.uid === me))
          .map((b) => view(b.r)),
      })
    }

    const [, accountId, boxId, list2, uid] = user!
    if (request.method !== 'PUT' && request.method !== 'DELETE')
      return json({ error: 'method not allowed' }, 405)
    // A caller blocked from the box gets 404, as for a box that is not there.
    const caller = await authorizeBox(
      dir,
      ctx.identity,
      accountId,
      boxId,
      'boxes.users.manage'
    )
    // Only a box of this account. An unknown box is 404, as for an outsider.
    if (!(await accountBoxes(ctx, accountId)).some((r) => r.name === boxId))
      throw new HttpError(404, 'not found')
    const blockedGroup = blockedPath(boxId)

    // Grants and blocks share the same target boundary. In particular a
    // manager cannot give themselves a gateway role or edit a peer.
    const target = await dir.roleOf(accountId, uid)
    if (!target) throw new HttpError(404, 'not found')
    if (!mayBlock(caller, target, uid === ctx.identity.uid))
      throw new HttpError(403, 'forbidden')

    if (list2 === 'blocked') {
      const on = request.method === 'PUT'
      // Off the user list first, so the box job never sees the person on
      // both lists, then onto the no-access list.
      if (on) await dir.setBoxUser(accountId, boxId, uid, null)
      await dir.setInGroup(accountId, uid, blockedGroup, on)
      await audit(
        ctx,
        accountId,
        on ? 'box.block' : 'box.unblock',
        `${boxId}/${uid}`
      )
      await queueUsers(ctx, accountId, boxId)
      return json({ box: boxId, uid, blocked: on, applied: false })
    }

    const level = request.method === 'PUT' ? await readLevel(request) : null
    // A customer admin already inherits administer. An operate override
    // would not lower their effective level. Staff use explicit grants.
    if (
      target === 'admin' &&
      level === 'operate' &&
      accountId !== ctx.staffAccount
    )
      throw new ConflictError(
        'Organisation admins inherit computer admin access.'
      )
    if (level && (await dir.inGroup(accountId, uid, blockedGroup)))
      throw new ConflictError(
        'This person is on the box no-access list. Unblock them first.'
      )
    // Refuses a person who is not a member of the account (404).
    await dir.setBoxUser(accountId, boxId, uid, level)
    await audit(
      ctx,
      accountId,
      level ? `box.user.${level}` : 'box.user.remove',
      `${boxId}/${uid}`
    )
    await queueUsers(ctx, accountId, boxId)
    return json({ box: boxId, uid, level, applied: false })
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400)
    throw e
  }
}
