import { HttpError } from './authz'
import type { chatwootClaimsConfig } from './chatwoot-claims'
import { processChatwootDelivery } from './chatwoot-delivery'
import { CHATWOOT_REVIEW_DELAY } from './chatwoot-inbound'
import { processChatwootProvision } from './chatwoot-provision'
import type { ConsoleDb } from './db'

type Desk = NonNullable<ReturnType<typeof chatwootClaimsConfig>>
type PendingReview = {
  id: string
  ticketId: string
  account: string
  title: string
  kind: 'message' | 'conversation' | 'destination' | 'queued'
  attemptedAt: number | null
  conversationId: number | null
  contactId: number | null
  excerpt: string | null
}

// A missing bridge configuration also hides the normal recovery list.
// Inspect one existing Console ticket before considering any operator action.
// This lookup never creates a contact, queues a message or grants access.
export async function provisionStatus(
  db: ConsoleDb,
  account: string,
  id: string
) {
  const row = await db
    .prepare(
      `
    SELECT t.state, p.ticket_id AS queued, p.attempted_at, l.ticket_id AS linked,
           l.destination_blocked
      FROM support_tickets t
      LEFT JOIN support_chatwoot_provision p ON p.ticket_id=t.id
      LEFT JOIN support_chatwoot_links l ON l.ticket_id=t.id
     WHERE t.account_id=? AND t.id=? AND t.source='console'
  `
    )
    .bind(account, id)
    .first<{
      state: string
      queued: string | null
      attempted_at: number | null
      linked: string | null
      destination_blocked: number | null
    }>()
  if (!row) throw new HttpError(404, 'not found')
  const status = row.linked
    ? row.destination_blocked
      ? 'blocked'
      : 'linked'
    : !row.queued
      ? 'no_record'
      : row.attempted_at === null
        ? 'queued'
        : 'check_receipt'
  return { status, state: row.state }
}

export async function listChatwootRecovery(
  db: ConsoleDb,
  desk: Desk,
  now = Date.now()
) {
  const inboxes = [...desk.inboxIds]
  const due = now - CHATWOOT_REVIEW_DELAY
  const [messages, provisioned, held] = await Promise.all([
    db
      .prepare(
        `
      SELECT CAST(d.message_id AS TEXT) AS id, t.id AS "ticketId", t.account_id AS account, t.title,
             'message' AS kind, d.attempted_at AS "attemptedAt",
             l.conversation_id AS "conversationId", l.contact_id AS "contactId",
             SUBSTR(m.body, 1, 120) AS excerpt
        FROM support_chatwoot_delivery d
        JOIN support_messages m ON m.id = d.message_id
        JOIN support_tickets t ON t.id = m.ticket_id
        JOIN support_chatwoot_links l ON l.ticket_id = t.id
       WHERE d.remote_message_id IS NULL AND d.attempted_at <= ? AND l.destination_blocked = 0
         AND l.account_id = ? AND l.inbox_id IN (${inboxes.map(() => '?').join(', ')})
       ORDER BY d.attempted_at, d.message_id LIMIT 30
    `
      )
      .bind(due, desk.accountId, ...inboxes)
      .all<PendingReview>(),
    desk.inboxIds.has(desk.platformInboxId)
      ? db
          .prepare(
            `
      WITH due AS (
        SELECT p.ticket_id, t.account_id, t.title, p.attempted_at, p.contact_id,
               COALESCE(p.attempted_at, t.created_at) AS since,
               ROW_NUMBER() OVER (
                 PARTITION BY (p.attempted_at IS NULL)
                 ORDER BY CASE WHEN p.attempted_at IS NULL AND t.state <> 'open' THEN 1 ELSE 0 END,
                          COALESCE(p.attempted_at, t.created_at), p.ticket_id
               ) AS position
          FROM support_chatwoot_provision p JOIN support_tickets t ON t.id = p.ticket_id
         WHERE COALESCE(p.attempted_at, t.created_at) <= ?
           AND (p.attempted_at IS NOT NULL OR t.state <> 'closed')
           AND NOT EXISTS (SELECT 1 FROM support_chatwoot_links l WHERE l.ticket_id = p.ticket_id)
      )
      SELECT ticket_id AS id, ticket_id AS "ticketId", account_id AS account, title,
             CASE WHEN attempted_at IS NULL THEN 'queued' ELSE 'conversation' END AS kind,
             attempted_at AS "attemptedAt", NULL AS "conversationId",
             CASE WHEN attempted_at IS NOT NULL THEN contact_id END AS "contactId", NULL AS excerpt
        FROM due
       WHERE position <= 30
       ORDER BY position, since, ticket_id
    `
          )
          .bind(due)
          .all<PendingReview>()
      : undefined,
    db
      .prepare(
        `
        SELECT t.id, t.id AS "ticketId", t.account_id AS account, t.title,
               'destination' AS kind, l.destination_blocked AS "attemptedAt",
               l.conversation_id AS "conversationId", l.contact_id AS "contactId", NULL AS excerpt
          FROM support_chatwoot_links l JOIN support_tickets t ON t.id = l.ticket_id
         WHERE l.destination_blocked > 0
           AND l.account_id = ? AND l.inbox_id IN (${inboxes.map(() => '?').join(', ')})
         ORDER BY l.destination_blocked DESC, l.ticket_id LIMIT 30
      `
      )
      .bind(desk.accountId, ...inboxes)
      .all<PendingReview>(),
  ])
  const provisions = provisioned?.results ?? []
  const uncertainSends = [
    ...messages.results,
    ...provisions.filter((send) => send.kind === 'conversation'),
  ]
    .sort((a, b) => (a.attemptedAt ?? 0) - (b.attemptedAt ?? 0))
    .slice(0, 30)
  return [
    ...held.results,
    ...provisions.filter((send) => send.kind === 'queued'),
    ...uncertainSends,
  ].map((send) => ({
    ...send,
    canRetry:
      send.kind === 'message' ||
      (send.kind === 'conversation' && !!desk.provision),
  }))
}

export async function retryChatwootSend(
  db: ConsoleDb,
  desk: Desk,
  kind: unknown,
  id: unknown,
  attemptedAt: unknown,
  now = Date.now()
) {
  if (
    typeof id !== 'string' ||
    typeof attemptedAt !== 'number' ||
    !Number.isSafeInteger(attemptedAt) ||
    attemptedAt <= 0
  )
    throw new HttpError(400, 'Select a send to review.')
  if (
    kind === 'message' &&
    /^[1-9]\d{0,15}$/.test(id) &&
    Number.isSafeInteger(Number(id))
  )
    return processChatwootDelivery(
      db,
      desk.reader,
      desk,
      desk.platformInboxId,
      now,
      { id: Number(id), attemptedAt }
    )
  if (
    kind === 'conversation' &&
    /^s[0-9a-hjkmnp-tv-z]{9}$/.test(id) &&
    desk.provision
  )
    return processChatwootProvision(db, desk.reader, desk.provision, now, {
      id,
      attemptedAt,
    })
  throw new HttpError(400, 'Select a send to review.')
}
