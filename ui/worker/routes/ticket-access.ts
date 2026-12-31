// What a box's agent may do with support tickets (ticket-access.ts).
//   GET /api/claws/:box/ticket-access   -> {access, boxes}
//   PUT /api/claws/:box/ticket-access   {own, for, boxes, anyBox, account}
// Owner or Admin. The agent uses it through the box connector
// (connector-tickets.ts). Each change is audited as box.ticket-access.
import { audit } from '../audit'
import { authorizeBox, HttpError } from '../authz'
import { parseClaws } from '../claws'
import { parseAccess, readAccess, saveAccess } from '../ticket-access'
import { json, type Route } from './context'

const PATH = /^\/api\/claws\/([bc][0-9a-hjkmnp-tv-z]{5})\/ticket-access$/

export const handleTicketAccess: Route = async (request, ctx) => {
  const m = PATH.exec(ctx.url.pathname)
  if (!m) return null
  if (!ctx.dir || !ctx.data) return json({ error: 'not connected' }, 404)
  const box = m[1]
  const all = parseClaws(await ctx.claws.get('claws'))
  const account = all.find((r) => r.name === box && r.account)?.account
  if (!account) throw new HttpError(404, 'not found')
  const records = all.filter((r) => r.account === account)
  await authorizeBox(
    ctx.dir,
    ctx.identity,
    account,
    box,
    'boxes.tickets.manage'
  )
  const db = await ctx.data.forAccount(account)
  // The other boxes of the account, to pick from.
  const boxes = records
    .filter((r) => r.name !== box)
    .map((r) => ({ id: r.name, label: r.label }))
  if (request.method === 'GET')
    return json({ access: await readAccess(db, box), boxes })
  if (request.method !== 'PUT')
    return json({ error: 'method not allowed' }, 405)
  let value: unknown
  try {
    value = await request.json()
  } catch {
    throw new HttpError(400, 'send {own, for, boxes, anyBox, account}')
  }
  const access = parseAccess(value, new Set(boxes.map((b) => b.id)), box)
  await saveAccess(db, account, box, access, ctx.identity.uid)
  await audit(ctx, account, 'box.ticket-access', box)
  return json({ access, boxes })
}
