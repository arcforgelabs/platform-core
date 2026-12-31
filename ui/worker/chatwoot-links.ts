import type { ChatwootSyncHint } from './chatwoot-webhook'
import type { ConsoleDb } from './db'

function referenceValues(ref: ChatwootSyncHint) {
  return [ref.accountId, ref.inboxId, ref.conversationId]
}

export async function holdChatwootLink(db: ConsoleDb, ref: ChatwootSyncHint) {
  await db
    .prepare(
      `
      UPDATE support_chatwoot_links SET destination_blocked = ?
       WHERE account_id = ? AND inbox_id = ? AND conversation_id = ? AND destination_blocked = 0
    `
    )
    .bind(Date.now(), ...referenceValues(ref))
    .run()
}

/** The caller supplies a verified contact and an already-authorized Platform account. */
export async function linkChatwootTicket(
  db: ConsoleDb,
  ref: ChatwootSyncHint,
  ticket: { id: string; account: string },
  verifiedContactId: number
) {
  if (!Number.isSafeInteger(verifiedContactId) || verifiedContactId < 1)
    throw new Error('Verified Chatwoot contact required')

  const [, signal] = await db.batch([
    db
      .prepare(
        `
    INSERT INTO support_chatwoot_links
      (ticket_id, account_id, inbox_id, conversation_id, contact_id)
    SELECT id, ?, ?, ?, ? FROM support_tickets
      WHERE id = ? AND account_id = ?
    ON CONFLICT DO NOTHING
  `
      )
      .bind(
        ...referenceValues(ref),
        verifiedContactId,
        ticket.id,
        ticket.account
      ),
    db
      .prepare(
        `
    INSERT INTO support_chatwoot_inbound
      (account_id, inbox_id, conversation_id, revision, available_at)
    SELECT l.account_id, l.inbox_id, l.conversation_id, ?, ?
      FROM support_chatwoot_links l JOIN support_tickets t ON t.id = l.ticket_id
     WHERE l.account_id = ? AND l.inbox_id = ? AND l.conversation_id = ?
       AND l.contact_id = ? AND t.id = ? AND t.account_id = ?
    ON CONFLICT (account_id, inbox_id, conversation_id) DO UPDATE SET
      revision = excluded.revision, available_at = excluded.available_at
  `
      )
      .bind(
        crypto.randomUUID(),
        Date.now(),
        ...referenceValues(ref),
        verifiedContactId,
        ticket.id,
        ticket.account
      ),
  ])
  if (signal?.meta.changes !== 1)
    throw new Error('Chatwoot conversation cannot be linked to this ticket')
}
