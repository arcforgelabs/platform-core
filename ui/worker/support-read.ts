import { ChatwootApiError, platformContactIdentifier } from './chatwoot-api'
import type { ConsoleDb } from './db'
import { json, type RouteContext } from './routes/context'
import type { Ticket } from './support-tickets'

// Only attach positions to tickets already admitted by the account route.
// An absent table during additive rollout must not break the existing inbox.
function beforeMigration(error: unknown) {
  return (
    error instanceof Error &&
    /no such table: support_read_positions|relation "support_read_positions" does not exist/i.test(
      error.message
    )
  )
}
export async function withReceipts(
  db: ConsoleDb,
  viewer: string,
  tickets: Ticket[]
) {
  if (!tickets.length) return tickets
  try {
    const { results } = await db
      .prepare(
        `SELECT r.ticket_id,r.message_id,r.unread FROM support_read_positions r
 JOIN support_tickets t ON t.id=r.ticket_id WHERE t.account_id=? AND r.viewer=?`
      )
      .bind(tickets[0].account, viewer)
      .all<{ ticket_id: string; message_id: number; unread: number }>()
    const positions = new Map(
      results.map((r) => [
        r.ticket_id,
        { messageId: r.message_id, unread: r.unread === 1 },
      ])
    )
    for (const t of tickets) t.receipt = positions.get(t.id) ?? null
  } catch (error) {
    if (!beforeMigration(error)) throw error
  }
  return tickets
}

// Reconciliation also sees reads initiated outside the console. Never clear
// a deliberate unread reminder for the same message during a periodic sync.
export async function importContactSeen(
  db: ConsoleDb,
  ticket: string,
  viewer: string,
  seen: number
) {
  try {
    await db
      .prepare(
        `INSERT INTO support_read_positions(ticket_id,viewer,message_id,unread)
 SELECT m.ticket_id,?,m.id,0 FROM support_messages m
 WHERE m.ticket_id=? AND m.author_kind='staff' AND m.at<=?
 AND (m.chatwoot_message_id IS NOT NULL OR EXISTS (SELECT 1 FROM support_chatwoot_delivery d WHERE d.message_id=m.id AND d.remote_message_id IS NOT NULL))
 AND m.id=(SELECT id FROM support_messages WHERE ticket_id=? ORDER BY at DESC,id DESC LIMIT 1)
 ON CONFLICT(ticket_id,viewer) DO UPDATE SET message_id=excluded.message_id,unread=0
 WHERE support_read_positions.message_id<>excluded.message_id`
      )
      .bind(viewer, ticket, Math.floor(seen) * 1000, ticket)
      .run()
  } catch (error) {
    if (!beforeMigration(error)) throw error
  }
}

export async function setReceipt(
  db: ConsoleDb,
  ctx: RouteContext,
  t: Ticket,
  messageId: number,
  unread: boolean
) {
  const viewer = ctx.identity.uid
  if (!viewer) return json({ error: 'Not found' }, 404)
  const row = await db
    .prepare(
      `SELECT m.id,m.author_kind,COALESCE(m.chatwoot_message_id,d.remote_message_id) AS chatwoot_message_id,l.account_id,l.inbox_id,l.conversation_id,l.contact_id,l.destination_blocked
 FROM support_messages m LEFT JOIN support_chatwoot_delivery d ON d.message_id=m.id LEFT JOIN support_chatwoot_links l ON l.ticket_id=m.ticket_id
 WHERE m.ticket_id=? ORDER BY m.at DESC,m.id DESC LIMIT 1`
    )
    .bind(t.id)
    .first<{
      id: number
      author_kind: string
      chatwoot_message_id: number | null
      account_id: number | null
      inbox_id: number
      conversation_id: number
      contact_id: number
      destination_blocked: number
    }>()
  if (!row || row.id !== messageId)
    return json({ error: 'Conversation changed. Refresh and try again.' }, 409)
  if (
    !unread &&
    viewer === t.openedBy &&
    row.author_kind === 'staff' &&
    row.chatwoot_message_id &&
    row.account_id &&
    !t.channel
  ) {
    const desk = ctx.chatwootClaims?.()
    if (
      !desk?.provision ||
      row.destination_blocked ||
      desk.accountId !== row.account_id ||
      desk.provision.inboxId !== row.inbox_id
    )
      return json({ error: 'Unable to update read status.' }, 503)
    try {
      await desk.reader.markContactSeen(
        {
          accountId: row.account_id,
          inboxId: row.inbox_id,
          conversationId: row.conversation_id,
          contactId: row.contact_id,
          expectedIdentifier: await platformContactIdentifier(
            t.account,
            viewer
          ),
        },
        desk.provision.identityKey,
        row.chatwoot_message_id
      )
    } catch (e) {
      return json(
        { error: 'Unable to update read status.' },
        e instanceof ChatwootApiError && e.status === 409 ? 409 : 502
      )
    }
  }
  const saved = await db
    .prepare(
      `INSERT INTO support_read_positions(ticket_id,viewer,message_id,unread)
 SELECT ?,?,?,? WHERE ?=(SELECT id FROM support_messages WHERE ticket_id=? ORDER BY at DESC,id DESC LIMIT 1)
 ON CONFLICT(ticket_id,viewer) DO UPDATE SET message_id=excluded.message_id,unread=excluded.unread`
    )
    .bind(t.id, viewer, messageId, unread ? 1 : 0, messageId, t.id)
    .run()
  if (saved.meta.changes !== 1)
    return json({ error: 'Conversation changed. Refresh and try again.' }, 409)
  return json({ messageId, unread })
}
