// Support tickets for a box's agent, through the box connector
// (connector-api.ts finds the box from its Access service token and calls
// this). The box ID always comes from the token, never the path or body.
//
//   GET  /api/connector/tickets                -> {tickets, access, box}
//   POST /api/connector/tickets  {title, body, box?}  box: the box the ticket
//                                is for; left out = this box, null = none
//   GET  /api/connector/tickets/:t             -> {ticket, messages}
//   POST /api/connector/tickets/:t/messages  {body}
//   PUT  /api/connector/tickets/:t  {state: 'open' | 'closed'}
//
// ticket-access.ts decides what the agent may read and write; an Owner or
// Admin sets it (routes/ticket-access.ts).
import { auditIn } from './audit'
import { HttpError } from './authz'
import { parseClaws } from './claws'
import type { ConsoleDb } from './db'
import { json } from './routes/context'
import {
  acceptsSessionOrigin,
  BODY_MAX,
  createTicket,
  getTicket,
  listTickets,
  reply,
  setState,
  text,
  type TicketSessionOrigin,
  ticketMessages,
  TITLE_MAX,
} from './support-tickets'
import { atLeast, levelFor, mayOpen, readAccess } from './ticket-access'

const PATH =
  /^\/api\/connector\/tickets(?:\/(s[0-9a-hjkmnp-tv-z]{9})(\/messages)?)?$/
// A ticket body is 4000 characters at most; this leaves room for JSON.
const MAX_BODY = 16 * 1024
const TRANSCRIPT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function sessionOrigin(value: unknown): TicketSessionOrigin | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new HttpError(400, 'invalid session origin')
  const { key, id, revision } = value as Record<string, unknown>
  if (
    Object.keys(value).length !== 3 ||
    typeof key !== 'string' ||
    !key.trim() ||
    key.length > 512 ||
    Array.from(key).some(
      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127
    ) ||
    typeof id !== 'string' ||
    !TRANSCRIPT_ID.test(id) ||
    typeof revision !== 'string' ||
    !TRANSCRIPT_ID.test(revision)
  )
    throw new HttpError(400, 'invalid session origin')
  return { key, id, revision }
}

async function availableOrigin(db: ConsoleDb, value: unknown) {
  const origin = sessionOrigin(value)
  return origin && (await acceptsSessionOrigin(db)) ? origin : undefined
}

async function body(
  request: Request,
  keys: readonly string[]
): Promise<Record<string, unknown>> {
  const hint = `send {${keys.join(', ')}}`
  if (
    !(request.headers.get('content-type') ?? '').startsWith('application/json')
  )
    throw new HttpError(400, hint)
  const raw = await request.text()
  if (raw.length > MAX_BODY) throw new HttpError(400, 'too large')
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    throw new HttpError(400, hint)
  }
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !keys.includes(k))
  )
    throw new HttpError(400, hint)
  return v as Record<string, unknown>
}

export async function handleConnectorTickets(
  request: Request,
  db: ConsoleDb,
  box: string,
  claws: KVNamespace,
  provisionInChatwoot = false,
  syncStatusInChatwoot = false
): Promise<Response> {
  try {
    return await route(
      request,
      db,
      box,
      claws,
      provisionInChatwoot,
      syncStatusInChatwoot
    )
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status)
    throw e
  }
}

async function route(
  request: Request,
  db: ConsoleDb,
  self: string,
  claws: KVNamespace,
  provisionInChatwoot: boolean,
  syncStatusInChatwoot: boolean
): Promise<Response> {
  const url = new URL(request.url)
  const m = PATH.exec(url.pathname)
  if (!m) return json({ error: 'not found' }, 404)
  const records = parseClaws(await claws.get('claws'))
  const record = records.find((r) => r.name === self && r.account)
  if (!record) return json({ error: 'not found' }, 404)
  const account = record.account!
  const access = await readAccess(db, self)
  const name = record.label || self
  // The agent's changes go to the account's audit list as agent:<box>.
  const log = (action: string, target: string) =>
    auditIn(db, `agent:${self}`, account, action, target)

  if (!m[1]) {
    if (request.method === 'GET') {
      const all = await listTickets(db, { account })
      const tickets = all.filter((t) =>
        atLeast(levelFor(access, self, t), 'read')
      )
      return json({
        tickets,
        access,
        box: self,
        acceptsSessionOrigin:
          url.searchParams.get('session-origin') === '1' &&
          (await acceptsSessionOrigin(db)),
      })
    }
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405)
    const v = await body(request, ['title', 'body', 'box', 'originSession'])
    let target: string | null = self
    if (v.box === null) target = null
    else if (v.box !== undefined) {
      const named = records.find(
        (r) => r.name === v.box && r.account === account
      )
      if (!named) throw new HttpError(400, 'box is not a box of this account')
      target = named.name
    }
    if (!mayOpen(access, self, target))
      throw new HttpError(403, 'This agent may not open that ticket.')
    const ticket = await createTicket(db, {
      account,
      box: target,
      originBox: self,
      title: text(v.title, TITLE_MAX, 'a title'),
      body: text(v.body, BODY_MAX, 'the details'),
      by: `agent:${self}`,
      name,
      kind: 'agent',
      originSession: await availableOrigin(db, v.originSession),
      provisionInChatwoot,
    })
    await log('support.ticket', ticket.id)
    return json({ ticket }, 201)
  }

  const ticket = await getTicket(db, m[1])
  // A ticket the agent may not read is gone for it.
  const lvl =
    ticket && ticket.account === account
      ? levelFor(access, self, ticket)
      : 'none'
  if (!ticket || lvl === 'none') throw new HttpError(404, 'not found')
  if (request.method === 'GET' && !m[2])
    return json({ ticket, messages: await ticketMessages(db, ticket.id) })
  if (lvl !== 'write')
    throw new HttpError(403, 'This agent may only read this ticket.')
  if (m[2]) {
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405)
    const v = await body(request, ['body', 'originSession'])
    await reply(db, ticket, {
      by: `agent:${self}`,
      name,
      kind: 'agent',
      originSession: await availableOrigin(db, v.originSession),
      body: text(v.body, BODY_MAX, 'a reply'),
      state: 'open',
      syncStatusInChatwoot,
    })
    return json({ ok: true }, 201)
  }
  if (request.method !== 'PUT')
    return json({ error: 'method not allowed' }, 405)
  const v = await body(request, ['state'])
  if (v.state !== 'open' && v.state !== 'closed')
    throw new HttpError(400, 'An agent can close or open a ticket again.')
  await setState(
    db,
    ticket.id,
    v.state,
    { by: `agent:${self}`, name, kind: 'agent' },
    undefined,
    syncStatusInChatwoot
  )
  await log(`support.${v.state}`, ticket.id)
  return json({ ok: true })
}
