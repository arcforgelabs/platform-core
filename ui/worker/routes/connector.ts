// The people side of the box connector contract (connector/contract.ts).
//
//   GET /api/accounts/:id/boxes/:box/connector   wanted state, the box's
//                                                last report, connected
//   PUT /api/accounts/:id/boxes/:box/connector   {fields: {name: value|null}}
//                                                Owner or Admin: the next
//                                                wanted version
//
// A change here only writes the console's wish. The box connector reads it
// (connector-api.ts), applies it through stock OpenClaw, and reports back;
// until then the answer says pending. Platform-owned fields are never
// set from here. A custom picture needs the upload route, a later step.
import { audit } from '../audit'
import { allowed, authorizeBox, HttpError } from '../authz'
import { parseClaws, type ClawRecord } from '../claws'
import {
  ContractError,
  FIELDS,
  ownerOf,
  parseChange,
  type FieldName,
} from '../connector/contract'
import { readConnection } from '../connector/health'
import {
  changeWanted,
  publicWanted,
  readReported,
  readWanted,
  StaleError,
} from '../connector/store'
import type { ConsoleDb } from '../db'
import type { Role } from '../keycloak'
import { json, type Route, type RouteContext } from './context'

const ACCOUNT = '(c[0-9a-hjkmnp-tv-z]{5})'
const BOX = '([bc][0-9a-hjkmnp-tv-z]{5})'
const PATH = new RegExp(`^/api/accounts/${ACCOUNT}/boxes/${BOX}/connector$`)

class BadRequest extends Error {}

async function box(
  ctx: RouteContext,
  accountId: string,
  boxId: string
): Promise<ClawRecord> {
  const record = parseClaws(await ctx.claws.get('claws')).find(
    (r) => r.name === boxId && r.account === accountId
  )
  if (!record) throw new HttpError(404, 'not found')
  return record
}

// An Owner or Admin of the account, or a person on the box's user list.
async function viewer(
  ctx: RouteContext,
  accountId: string,
  boxId: string
): Promise<Role> {
  const role = await authorizeBox(
    ctx.dir!,
    ctx.identity,
    accountId,
    boxId,
    'boxes.read'
  )
  if (role === 'owner' || role === 'admin') return role
  const users = await ctx.dir!.boxUsers(accountId, boxId)
  if (!users.some((u) => u.uid === ctx.identity.uid))
    throw new HttpError(404, 'not found')
  return role
}

async function view(db: ConsoleDb, boxId: string, role: Role) {
  const [wanted, reported, health] = await Promise.all([
    readWanted(db, boxId),
    readReported(db, boxId),
    readConnection(db, boxId),
  ])
  const version = wanted?.version ?? 0
  return {
    box: boxId,
    can_change:
      health === 'connected' && allowed(role, 'boxes.settings.manage'),
    owners: Object.fromEntries(
      (Object.keys(FIELDS) as FieldName[]).map((n) => [n, ownerOf(n)])
    ),
    wanted: publicWanted(wanted),
    reported: reported
      ? {
          applied_version: reported.applied_version,
          fields: reported.fields,
          results: reported.results,
          status: reported.status,
          at: reported.reported_at,
        }
      : null,
    connected: health === 'connected',
    health: health ?? 'unknown',
    pending: version > (reported?.applied_version ?? 0),
  }
}

async function change(request: Request) {
  let value: unknown
  try {
    value = await request.json()
  } catch {
    throw new BadRequest('send {"fields": {...}}')
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.keys(value).some((k) => k !== 'fields')
  )
    throw new BadRequest('send {"fields": {...}}')
  let fields
  try {
    fields = parseChange((value as { fields: unknown }).fields)
  } catch (e) {
    if (e instanceof ContractError) throw new BadRequest(e.message)
    throw e
  }
  for (const [name, v] of Object.entries(fields) as [FieldName, unknown][]) {
    if (ownerOf(name) !== 'user')
      throw new HttpError(403, `${name} is kept by Arc Forge`)
    if (
      name === 'agent.picture' &&
      (v as { source?: string } | null)?.source === 'custom'
    )
      throw new BadRequest('upload a custom picture with the picture upload')
  }
  return fields
}

export const handleConnectorSettings: Route = async (request, ctx) => {
  const hit = PATH.exec(ctx.url.pathname)
  if (!hit) return null
  if (!ctx.data || !ctx.dir) return json({ error: 'not connected' }, 404)
  const [, accountId, boxId] = hit
  try {
    const record = await box(ctx, accountId, boxId)
    const db = await ctx.data.forAccount(accountId)
    if (request.method === 'GET')
      return json(
        await view(db, record.name, await viewer(ctx, accountId, boxId))
      )
    if (request.method === 'PUT') {
      const role = await authorizeBox(
        ctx.dir,
        ctx.identity,
        accountId,
        boxId,
        'boxes.settings.manage'
      )
      const fields = await change(request)
      if ((await readConnection(db, boxId)) !== 'connected')
        return json(
          { error: 'Settings are read-only until the next connection report.' },
          409
        )
      try {
        await changeWanted(
          db,
          accountId,
          record.name,
          fields,
          ctx.identity.uid ?? '',
          Date.now()
        )
      } catch (e) {
        if (e instanceof StaleError)
          return json(
            { error: 'Someone changed this box a moment ago. Try again.' },
            409
          )
        throw e
      }
      await audit(
        ctx,
        accountId,
        'box.settings',
        `${record.name}/${Object.keys(fields).sort().join(',')}`
      )
      return json(await view(db, record.name, role))
    }
    return json({ error: 'method not allowed' }, 405)
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status)
    if (e instanceof BadRequest) return json({ error: e.message }, 400)
    throw e
  }
}
