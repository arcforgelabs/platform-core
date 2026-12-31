// Support tickets (migrations/0020_support_tickets.sql). The routes check who
// may act (routes/tickets.ts); this file only reads and writes the tables,
// so the box connector can open a ticket for an agent with the same code.
//
// States: open = Arc Forge acts next, waiting = the customer acts next,
// closed. A customer's reply opens the ticket again; a staff reply sets
// waiting unless the staff person picks another state.
import { HttpError } from './authz'
import type { ConsoleDb } from './db'
import { invitation } from './reef-chat'

export type TicketState = 'open' | 'waiting' | 'closed'
export type AuthorKind = 'customer' | 'staff' | 'agent'

export type Ticket = {
  receipt?: { messageId: number; unread: boolean } | null
  latest?: Pick<TicketMessage, 'id' | 'kind' | 'body'>
  id: string
  account: string
  // The box the ticket is for (changeable), and the box whose agent opened
  // it (fixed; null when a person opened it).
  box: string | null
  originBox: string | null
  title: string
  state: TicketState
  openedBy: string
  openedName: string
  source: 'console' | 'agent'
  channel?: 'email' | 'sms'
  created: string
  updated: string
  // Who closed it. Missing on a ticket closed before 0054.
  closedBy?: { name: string; kind: AuthorKind; at: string; box?: string }
}

// The person, staff member or agent that changes a ticket's state.
export type TicketActor = { by: string; name: string; kind: AuthorKind }

export type TicketMessage = {
  chatRequest?: true
  id: number
  author: string
  kind: AuthorKind
  originBox?: string
  hasImage?: boolean
  // Added by withFiles (support-files.ts).
  file?: { id: string; name: string; type: string; size: number }
  sessionLink?: string
  body: string
  at: string
}

const TICKET_ID = /^s[0-9a-hjkmnp-tv-z]{9}$/
export const STATES: readonly TicketState[] = ['open', 'waiting', 'closed']
export const TITLE_MAX = 120
export const BODY_MAX = 4000
// A guard against a loop (an agent that opens ticket after ticket): an
// account keeps at most this many tickets that are not closed.
const OPEN_MAX = 50
const MESSAGES_MAX = 200

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

export function newTicketId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  return 's' + [...bytes].map((b) => ALPHABET[b % 32]).join('')
}

type Row = {
  id: string
  account_id: string
  box_id: string | null
  origin_box: string | null
  title: string
  state: TicketState
  opened_by: string
  opened_name: string
  source: 'console' | 'agent'
  request_channel?: Ticket['channel'] | null
  created_at: number
  updated_at: number
  closed_by_uid?: string | null
  closed_by_name?: string | null
  closed_by_kind?: AuthorKind | null
  closed_at?: number | null
}

const INSERT_COLUMNS =
  'id, account_id, box_id, origin_box, title, state, opened_by, opened_name, source, created_at, updated_at'

function toTicket(r: Row): Ticket {
  const box = AGENT_ORIGIN.exec(r.closed_by_uid ?? '')?.[1]
  return {
    id: r.id,
    account: r.account_id,
    box: r.box_id,
    originBox: r.origin_box,
    title: r.title,
    state: r.state,
    openedBy: r.opened_by,
    openedName: r.opened_name,
    source: r.source,
    ...(r.request_channel ? { channel: r.request_channel } : {}),
    created: new Date(r.created_at).toISOString(),
    updated: new Date(r.updated_at).toISOString(),
    ...(r.state === 'closed' &&
    r.closed_by_name &&
    r.closed_by_kind &&
    r.closed_at
      ? {
          closedBy: {
            name: r.closed_by_name,
            kind: r.closed_by_kind,
            at: new Date(r.closed_at).toISOString(),
            ...(box ? { box } : {}),
          },
        }
      : {}),
  }
}

// A JSON body as a plain object with only the given keys, or a 400.
export async function readBody(
  request: Request,
  keys: readonly string[],
  hint: string
): Promise<Record<string, unknown>> {
  let value: unknown
  try {
    value = await request.json()
  } catch {
    throw new HttpError(400, hint)
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw new HttpError(400, hint)
  return value as Record<string, unknown>
}

export function text(value: unknown, max: number, what: string): string {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!v || v.length > max)
    throw new HttpError(400, `Give ${what} in 1 to ${max} characters.`)
  return v
}

export type TicketSessionOrigin = { key: string; id: string; revision: string }

const AGENT_ORIGIN = /^agent:([bc][0-9a-hjkmnp-tv-z]{5})$/
const AGENT_SESSION_KEY = /^agent:([a-z0-9][a-z0-9_-]{0,63}):/

export async function acceptsSessionOrigin(db: ConsoleDb): Promise<boolean> {
  try {
    await db
      .prepare(
        'SELECT origin_session_key, origin_session_id, origin_session_revision FROM support_messages LIMIT 0'
      )
      .all()
    return true
  } catch (error) {
    // A Worker can be live before the matching database migration runs.
    if (
      error instanceof Error &&
      /(?:no such column: origin_session_(?:key|id|revision)|column "origin_session_(?:key|id|revision)" does not exist)/i.test(
        error.message
      )
    )
      return false
    throw error
  }
}

export function insertMessage(
  db: ConsoleDb,
  ticketId: string,
  input: {
    by: string
    name: string
    kind: AuthorKind
    body: string
    originSession?: TicketSessionOrigin
    image?: string
    requestId?: string
  },
  now: number
) {
  const { by, name, kind, body, originSession } = input
  if (kind === 'customer' && input.requestId) {
    return db
      .prepare(insertKeyedMessage)
      .bind(
        ticketId,
        by,
        name,
        kind,
        body,
        now,
        input.requestId,
        input.image ?? null
      )
  }
  if (kind === 'agent' && originSession) {
    return db
      .prepare(
        'INSERT INTO support_messages (ticket_id, author_uid, author_name, author_kind, body, at, origin_session_key, origin_session_id, origin_session_revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        ticketId,
        by,
        name,
        kind,
        body,
        now,
        originSession.key,
        originSession.id,
        originSession.revision
      )
  }
  // This path also works before the session columns are deployed.
  return db
    .prepare(
      'INSERT INTO support_messages (ticket_id, author_uid, author_name, author_kind, body, at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .bind(ticketId, by, name, kind, body, now)
}

// Bind the original request, independent of the generated title and later
// staff box changes. Never return a ticket without a fresh access check.
export async function creationReceipt(
  db: ConsoleDb,
  account: string,
  uid: string,
  key: string,
  body: string,
  box: string | null,
  suppliedTitle: string | null,
  image?: string
) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(
      JSON.stringify([
        account,
        uid,
        key,
        body,
        box,
        suppliedTitle,
        ...(image ? [image] : []),
      ])
    )
  )
  const digest = btoa(String.fromCharCode(...new Uint8Array(bytes)))
  return {
    receipt: { key, digest },
    async lookup() {
      const row = await db
        .prepare(findReceipt)
        .bind(account, uid, key)
        .first<{ id: string; creation_digest: string }>()
      if (!row) return null
      if (row.creation_digest !== digest) return 'conflict' as const
      const ticket = await getTicket(db, row.id)
      if (!ticket) throw new HttpError(404, 'not found')
      return ticket
    },
  }
}

const findReceipt =
  'SELECT id, creation_digest FROM support_tickets WHERE account_id = ? AND opened_by = ? AND creation_key = ?'

export async function createTicket(
  db: ConsoleDb,
  input: {
    account: string
    box: string | null
    // The box whose agent opens it; null for a person in the console.
    originBox: string | null
    title: string
    body: string
    by: string
    name: string
    kind: 'customer' | 'agent'
    originSession?: TicketSessionOrigin
    image?: string
    requestId?: string
    receipt?: { key: string; digest: string }
    provisionInChatwoot?: boolean
  },
  now = Date.now()
): Promise<Ticket> {
  const open = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM support_tickets WHERE account_id = ? AND state != 'closed'"
    )
    .bind(input.account)
    .first<{ n: number }>()
  if ((open?.n ?? 0) >= OPEN_MAX)
    throw new HttpError(
      400,
      `This account has ${OPEN_MAX} tickets that are not closed. Close some first.`
    )
  const id = newTicketId()
  const source = input.kind === 'agent' ? 'agent' : 'console'
  await db.batch([
    db
      .prepare(
        `INSERT INTO support_tickets (${INSERT_COLUMNS}${input.receipt ? ', creation_key, creation_digest' : ''})
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?${input.receipt ? ', ?, ?' : ''})`
      )
      .bind(
        id,
        input.account,
        input.box,
        input.originBox,
        input.title,
        input.by,
        input.name,
        source,
        now,
        now,
        ...(input.receipt ? [input.receipt.key, input.receipt.digest] : [])
      ),
    insertMessage(db, id, input, now),
    ...(input.provisionInChatwoot
      ? [
          db
            .prepare(
              'INSERT INTO support_chatwoot_provision (ticket_id, ticket_ref, check_at) VALUES (?, ?, ?)'
            )
            .bind(id, `arcforge-ticket:${crypto.randomUUID()}`, now),
        ]
      : []),
  ])
  return toTicket({
    id,
    account_id: input.account,
    box_id: input.box,
    origin_box: input.originBox,
    title: input.title,
    state: 'open',
    opened_by: input.by,
    opened_name: input.name,
    source,
    created_at: now,
    updated_at: now,
  })
}

// Tickets of one account, newest change first. by: only those this person
// opened (a User sees their own tickets only).
export async function listTickets(
  db: ConsoleDb,
  filter: {
    account?: string
    by?: string
    state?: TicketState
    includeLatest?: boolean
    after?: Ticket
  },
  limit = 200
): Promise<Ticket[]> {
  const where: string[] = []
  const args: unknown[] = []
  if (filter.account) {
    where.push('account_id = ?')
    args.push(filter.account)
  }
  if (filter.by) {
    where.push('opened_by = ?')
    args.push(filter.by)
  }
  if (filter.state) {
    where.push('state = ?')
    args.push(filter.state)
  }
  if (filter.after) {
    where.push('(updated_at < ? OR (updated_at = ? AND id > ?))')
    const time = Date.parse(filter.after.updated)
    args.push(time, time, filter.after.id)
  }

  // Keep the message lookup on the authorised customer page, out of staff lists.
  const page = `SELECT * FROM support_tickets ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC, id LIMIT ?`
  const preview = filter.account && filter.includeLatest
  const columns = preview
    ? ', m.id AS latest_id, m.author_kind AS latest_kind, substr(m.body,1,160) AS latest_body'
    : ''
  const join = preview
    ? `LEFT JOIN support_messages m ON m.ticket_id = t.id AND m.id = (
      SELECT z.id FROM support_messages z WHERE z.ticket_id = t.id ORDER BY z.at DESC, z.id DESC LIMIT 1
    )`
    : ''
  const rows = await db
    .prepare(
      `SELECT t.*${columns} FROM (${page}) t ${join} ORDER BY t.updated_at DESC, t.id`
    )
    .bind(...args, limit)
    .all<
      Row & {
        latest_id?: number | null
        latest_kind: AuthorKind
        latest_body: string
      }
    >()
  return rows.results.map((row) => {
    const ticket = toTicket(row)
    if (row.latest_id != null)
      ticket.latest = {
        id: row.latest_id,
        kind: row.latest_kind,
        body: row.latest_body,
      }
    return ticket
  })
}

export async function getTicket(
  db: ConsoleDb,
  id: string
): Promise<Ticket | null> {
  if (!TICKET_ID.test(id)) return null
  const row = await db
    .prepare(`SELECT * FROM support_tickets WHERE id = ?`)
    .bind(id)
    .first<Row>()
  return row ? toTicket(row) : null
}

export async function ticketMessages(
  db: ConsoleDb,
  id: string,
  maySeeOrigin?: (box: string) => boolean | Promise<boolean>,
  sessionLink?: (messageId: number) => string
): Promise<TicketMessage[]> {
  return (await ticketMessagePage(db, id, maySeeOrigin, sessionLink)).messages
}

export async function ticketMessagePage(
  db: ConsoleDb,
  id: string,
  maySeeOrigin?: (box: string) => boolean | Promise<boolean>,
  sessionLink?: (messageId: number) => string,
  before?: string | null
) {
  const cursor =
    before !== undefined && before !== null
      ? /^(\d{1,15})\.([1-9]\d{0,15})$/.exec(before)
      : null
  const at = cursor ? Number(cursor[1]) : Number.MAX_SAFE_INTEGER
  const messageId = cursor ? Number(cursor[2]) : Number.MAX_SAFE_INTEGER
  if ((before != null && !cursor) || !Number.isSafeInteger(messageId))
    throw new HttpError(400, 'This message page is unavailable.')
  const includeSession = !!sessionLink && (await acceptsSessionOrigin(db))
  const rows = await db
    .prepare(
      `SELECT id, author_uid, author_name, author_kind, body, at, CASE WHEN image_data IS NULL THEN 0 ELSE 1 END AS has_image${includeSession ? ', origin_session_key, origin_session_id, origin_session_revision' : ''}
       FROM support_messages WHERE ticket_id = ? AND (at, id) < (?, ?)
       ORDER BY at DESC, id DESC LIMIT ?`
    )
    .bind(id, at, messageId, MESSAGES_MAX + 1)
    .all<{
      id: number
      author_uid: string
      author_name: string
      author_kind: AuthorKind
      body: string
      at: number
      has_image: number
      origin_session_key?: string | null
      origin_session_id?: string | null
      origin_session_revision?: string | null
    }>()
  const page = rows.results.slice(0, MESSAGES_MAX).reverse()
  const oldest = page[0]
  const messages = await Promise.all(
    page.map(async (m) => {
      const message: TicketMessage = {
        id: m.id,
        author: m.author_name,
        kind: m.author_kind,
        body: m.body,
        ...(m.has_image ? { hasImage: true } : {}),
        at: new Date(m.at).toISOString(),
      }
      if (
        m.author_kind === 'staff' &&
        /^chatwoot:[1-9]\d*:[1-9]\d*$/.test(m.author_uid) &&
        invitation.test(m.body)
      )
        message.chatRequest = true
      // Connector writes stamp the authenticated sender on each message.
      // The ticket's affected box and original sender can both differ.
      const origin = AGENT_ORIGIN.exec(m.author_uid)?.[1]
      if (m.author_kind === 'agent' && origin && maySeeOrigin) {
        if (await maySeeOrigin(origin)) {
          message.originBox = origin
          if (
            m.origin_session_id &&
            m.origin_session_revision &&
            AGENT_SESSION_KEY.test(m.origin_session_key ?? '')
          )
            message.sessionLink = sessionLink?.(m.id)
        } else message.author = 'OpenClaw'
      }
      return message
    })
  )
  return {
    messages,
    ...(oldest && rows.results.length > MESSAGES_MAX
      ? { before: `${oldest.at}.${oldest.id}` }
      : {}),
  }
}

export async function ticketMessageSession(
  db: ConsoleDb,
  ticket: string,
  messageId: number
) {
  if (!Number.isSafeInteger(messageId) || !(await acceptsSessionOrigin(db)))
    return
  const row = await db
    .prepare(
      "SELECT author_uid, origin_session_key, origin_session_id, origin_session_revision FROM support_messages WHERE ticket_id = ? AND id = ? AND author_kind = 'agent'"
    )
    .bind(ticket, messageId)
    .first<{
      author_uid: string
      origin_session_key: string | null
      origin_session_id: string | null
      origin_session_revision: string | null
    }>()
  if (
    !row?.origin_session_id ||
    !row.origin_session_key ||
    !row.origin_session_revision
  )
    return
  const box = AGENT_ORIGIN.exec(row.author_uid)?.[1]
  const agent = AGENT_SESSION_KEY.exec(row.origin_session_key)?.[1]
  if (box && agent)
    return {
      box,
      agent,
      session: row.origin_session_id,
      revision: row.origin_session_revision,
    }
}

// Old installations still serve the existing ticket contract until 0049.
const keyProbe = 'SELECT request_id FROM support_messages LIMIT 0'
const creationProbe =
  'SELECT creation_key, creation_digest FROM support_tickets LIMIT 0'
export async function acceptsCreationKeys(db: ConsoleDb) {
  try {
    await db.prepare(creationProbe).all()
    return true
  } catch (e) {
    if (
      e instanceof Error &&
      /no such column: creation_(?:key|digest)|column "creation_(?:key|digest)" does not exist/i.test(
        e.message
      )
    )
      return false
    throw e
  }
}
// A Worker can be live before 0054 adds the columns.
export async function acceptsClosedBy(db: ConsoleDb) {
  try {
    await db.prepare(closedByProbe).all()
    return true
  } catch (e) {
    if (
      e instanceof Error &&
      /no such column: closed_|column "closed_\w+" does not exist/i.test(
        e.message
      )
    )
      return false
    throw e
  }
}
const closedByProbe =
  'SELECT closed_by_uid, closed_by_name, closed_by_kind, closed_at FROM support_tickets LIMIT 0'

// Every state write records who closed the ticket, or clears it on a reopen.
// Closing a closed ticket again keeps the first closer.
async function closedByWrite(
  db: ConsoleDb,
  state: TicketState,
  actor: TicketActor,
  now: number
) {
  if (!(await acceptsClosedBy(db))) return { set: '', args: [] }
  if (state !== 'closed')
    return {
      set: ', closed_by_uid = NULL, closed_by_name = NULL, closed_by_kind = NULL, closed_at = NULL',
      args: [],
    }
  const keep = (column: string, value = '?') =>
    `, ${column} = CASE WHEN state = 'closed' THEN ${column} ELSE ${value} END`
  return {
    set:
      keep('closed_by_uid') +
      keep('closed_by_name') +
      keep('closed_by_kind') +
      keep('closed_at', 'CAST(? AS BIGINT)'),
    args: [actor.by, actor.name, actor.kind, now],
  }
}

export async function acceptsReplyKeys(db: ConsoleDb) {
  try {
    await db.prepare(keyProbe).all()
    return true
  } catch (e) {
    if (
      e instanceof Error &&
      /no such column: request_id|column "request_id" does not exist/i.test(
        e.message
      )
    )
      return false
    throw e
  }
}

// A duplicate insert aborts the entire reply batch, including any status
// change. Read back only this customer's accepted message on this ticket.
export async function customerReply(
  db: ConsoleDb,
  ticket: Ticket,
  input: {
    by: string
    name: string
    body: string
    image?: string
    requestId: string
    syncStatusInChatwoot?: boolean
  }
) {
  const receipt = () =>
    db
      .prepare(readKeyedMessage)
      .bind(ticket.id, input.by, input.requestId)
      .first<{ id: number; body: string; image_data: string | null }>()
  let row = await receipt()
  if (!row) {
    try {
      await reply(db, ticket, { ...input, kind: 'customer', state: 'open' })
    } catch (error) {
      row = await receipt()
      if (!row) throw error
    }
    row ??= await receipt()
  }
  if (!row || !Number.isSafeInteger(row.id))
    throw new Error('Unconfirmed support reply')
  return row.body === input.body && row.image_data === (input.image ?? null)
    ? row.id
    : null
}

export async function assertRoom(db: ConsoleDb, ticketId: string) {
  const count = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM support_messages WHERE ticket_id = ? AND author_uid NOT LIKE 'chatwoot:%'"
    )
    .bind(ticketId)
    .first<{ n: number }>()
  if ((count?.n ?? 0) >= MESSAGES_MAX)
    throw new HttpError(
      400,
      'This ticket is full. Open a new ticket and name this one.'
    )
}

// Adds a reply and sets the ticket's new state in one batch.
export async function reply(
  db: ConsoleDb,
  ticket: Ticket,
  input: {
    by: string
    name: string
    kind: AuthorKind
    body: string
    originSession?: TicketSessionOrigin
    image?: string
    requestId?: string
    state: TicketState
    syncStatusInChatwoot?: boolean
  },
  now = Date.now()
): Promise<void> {
  await assertRoom(db, ticket.id)
  const state = await ticketStateWrite(
    db,
    ticket.id,
    input.state,
    input,
    now,
    input.syncStatusInChatwoot
  )
  await db.batch([insertMessage(db, ticket.id, input, now), state])
}

// A customer must act on the revision they read. Compare in the same
// statement that hands a status change to the Chatwoot sync worker.
export async function updateCustomerState(
  db: ConsoleDb,
  ticket: Ticket,
  state: TicketState,
  actor: TicketActor,
  sync = false
) {
  const previous = Date.parse(ticket.updated)
  const now = Math.max(Date.now(), previous + 1)
  const closed = await closedByWrite(db, state, actor, now)
  const write = sync
    ? db
        .prepare(
          `UPDATE support_tickets SET state = ?, updated_at = ?${closed.set}, chatwoot_status_revision = ?, chatwoot_status_check_at = ? WHERE id = ? AND account_id = ? AND updated_at = ? AND state = ?`
        )
        .bind(
          state,
          now,
          ...closed.args,
          crypto.randomUUID(),
          now,
          ticket.id,
          ticket.account,
          previous,
          ticket.state
        )
    : db
        .prepare(
          `UPDATE support_tickets SET state = ?, updated_at = ?${closed.set} WHERE id = ? AND account_id = ? AND updated_at = ? AND state = ?`
        )
        .bind(
          state,
          now,
          ...closed.args,
          ticket.id,
          ticket.account,
          previous,
          ticket.state
        )
  return (await write.run()).meta.changes === 1
}

export async function setState(
  db: ConsoleDb,
  id: string,
  state: TicketState,
  actor: TicketActor,
  now = Date.now(),
  syncStatusInChatwoot = false
): Promise<void> {
  await (
    await ticketStateWrite(db, id, state, actor, now, syncStatusInChatwoot)
  ).run()
}

export async function ticketStateWrite(
  db: ConsoleDb,
  id: string,
  state: TicketState,
  actor: TicketActor,
  now: number,
  syncStatusInChatwoot = false,
  // An extra condition on the ticket row.
  only: { sql: string; args: number[] } = { sql: '', args: [] }
) {
  const closed = await closedByWrite(db, state, actor, now)
  return syncStatusInChatwoot
    ? db
        .prepare(
          `
        UPDATE support_tickets SET state = ?, updated_at = ?${closed.set},
          chatwoot_status_revision = ?, chatwoot_status_check_at = ?
        WHERE id = ?${only.sql}
      `
        )
        .bind(
          state,
          now,
          ...closed.args,
          crypto.randomUUID(),
          now,
          id,
          ...only.args
        )
    : db
        .prepare(
          `UPDATE support_tickets SET state = ?, updated_at = ?${closed.set} WHERE id = ?${only.sql}`
        )
        .bind(state, now, ...closed.args, id, ...only.args)
}

// A rename does not change message order or read state.
export async function renameTicket(
  db: ConsoleDb,
  ticket: Ticket,
  title: string
) {
  const write = db
    .prepare(
      'UPDATE support_tickets SET title = ? WHERE id = ? AND account_id = ? AND title = ?'
    )
    .bind(title, ticket.id, ticket.account, ticket.title)
  return (await write.run()).meta.changes === 1
}

// Sets the box the ticket is for (null: the whole account).
export async function setBox(
  db: ConsoleDb,
  id: string,
  box: string | null,
  now = Date.now()
): Promise<void> {
  await db
    .prepare(
      'UPDATE support_tickets SET box_id = ?, updated_at = ? WHERE id = ?'
    )
    .bind(box, now, id)
    .run()
}

const insertKeyedMessage =
  'INSERT INTO support_messages (ticket_id,author_uid,author_name,author_kind,body,at,request_id,image_data) VALUES (?,?,?,?,?,?,?,?)'

const readKeyedMessage =
  "SELECT id,body,image_data FROM support_messages WHERE ticket_id = ? AND author_uid = ? AND request_id = ? AND author_kind = 'customer'"
