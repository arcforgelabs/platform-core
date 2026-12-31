import {
  ChatwootDestinationChanged,
  ChatwootRateLimit,
  platformContactIdentifier,
  recoverPlatformMessage,
  type ChatwootPlatformMessage,
  type createChatwootReader,
} from './chatwoot-api'
import {
  CHATWOOT_REVIEW_DELAY,
  type chatwootBridgeScope,
} from './chatwoot-inbound'
import { holdChatwootLink } from './chatwoot-links'
import type { ConsoleDb } from './db'

type Reader = ReturnType<typeof createChatwootReader>
type Scope = NonNullable<ReturnType<typeof chatwootBridgeScope>>
const RECOVERY_DELAY = 60_000

type PendingMessage = {
  id: number
  ticket_id: string
  account_id: number
  inbox_id: number
  conversation_id: number
  contact_id: number
  destination_proof: string | null
  platform_account: string
  opened_by: string
  author_kind: string
  image_data: string | null
  body: string
  channel: 'email' | 'sms' | null
}

export async function processChatwootDelivery(
  db: ConsoleDb,
  reader: Reader,
  scope: Scope,
  platformInboxId: number,
  now = Date.now(),
  review?: { id: number; attemptedAt: number }
) {
  const reviewMessageId = review?.id ?? 0
  const inboxes = [...scope.inboxIds]
  const pending = await db
    .prepare(
      `
    SELECT m.id, m.ticket_id, l.account_id, l.inbox_id, l.conversation_id, l.contact_id,
           l.destination_proof, t.account_id AS platform_account, t.opened_by,
           m.author_kind, m.body, m.image_data, c.channel
      FROM support_chatwoot_links l JOIN support_messages m ON m.ticket_id = l.ticket_id
      JOIN support_tickets t ON t.id = l.ticket_id
      LEFT JOIN support_chatwoot_delivery d ON d.message_id = m.id
      LEFT JOIN support_chatwoot_claims c ON c.account_id = l.account_id
        AND c.conversation_id = l.conversation_id AND c.inbox_id = l.inbox_id
        AND c.contact_id = l.contact_id AND c.claimed_ticket_id = l.ticket_id
     WHERE l.account_id = ? AND l.inbox_id IN (${inboxes.map(() => '?').join(', ')})
       AND l.destination_blocked = 0
       AND (l.inbox_id = ? OR c.channel IS NOT NULL) AND m.chatwoot_message_id IS NULL
       AND d.remote_message_id IS NULL
       AND ((? = 0 AND (d.check_at IS NULL OR d.check_at <= ?))
         OR (m.id = ? AND d.attempted_at = ? AND d.attempted_at <= ?))
     ORDER BY CASE WHEN d.attempted_at IS NULL THEN 0 ELSE 1 END, d.check_at, m.id
     LIMIT 1
  `
    )
    .bind(
      scope.accountId,
      ...inboxes,
      scope.inboxIds.has(platformInboxId) ? platformInboxId : 0,
      reviewMessageId,
      now,
      reviewMessageId,
      review?.attemptedAt ?? 0,
      now - CHATWOOT_REVIEW_DELAY
    )
    .first<PendingMessage>()
  if (!pending) return 'idle'

  await db
    .prepare(
      `
    INSERT INTO support_chatwoot_delivery (message_id, source_id)
    VALUES (?, ?) ON CONFLICT (message_id) DO NOTHING
  `
    )
    .bind(pending.id, `arcforge-message:${crypto.randomUUID()}`)
    .run()
  const delivery = await db
    .prepare(
      `
    SELECT source_id, attempted_at, check_at FROM support_chatwoot_delivery
     WHERE message_id = ? AND remote_message_id IS NULL
       AND ((? = 0 AND check_at <= ?) OR (? <> 0 AND attempted_at = ? AND attempted_at <= ?))
  `
    )
    .bind(
      pending.id,
      reviewMessageId,
      now,
      reviewMessageId,
      review?.attemptedAt ?? 0,
      now - CHATWOOT_REVIEW_DELAY
    )
    .first<{
      source_id: string
      attempted_at: number | null
      check_at: number
    }>()
  if (!delivery) return 'idle'

  const link = {
    accountId: pending.account_id,
    inboxId: pending.inbox_id,
    conversationId: pending.conversation_id,
    contactId: pending.contact_id,
    destinationProof: pending.destination_proof,
    expectedIdentifier: pending.destination_proof
      ? undefined
      : await platformContactIdentifier(
          pending.platform_account,
          pending.opened_by
        ),
  }
  const message: ChatwootPlatformMessage = {
    sourceId: delivery.source_id,
    ...platformMessage(pending),
    ...(pending.image_data ? { image: pending.image_data } : {}),
  }
  let remoteId: number | undefined
  let attempted = false
  try {
    if (delivery.attempted_at !== null || delivery.check_at > 0)
      remoteId = await recoverPlatformMessage(reader, link, message)
    if (
      remoteId === undefined &&
      reviewMessageId &&
      delivery.attempted_at !== null
    ) {
      const [reset] = await db.batch([
        db
          .prepare(
            `
          UPDATE support_chatwoot_delivery SET attempted_at = NULL, check_at = ?
           WHERE message_id = ? AND attempted_at = ? AND remote_message_id IS NULL
             AND EXISTS (
               SELECT 1 FROM support_chatwoot_links WHERE ticket_id = ? AND destination_blocked = 0
             )
        `
          )
          .bind(now, pending.id, delivery.attempted_at, pending.ticket_id),
        db
          .prepare(
            `
          UPDATE support_tickets SET chatwoot_status_revision = ?, chatwoot_status_check_at = ?
           WHERE id = ? AND EXISTS (
             SELECT 1 FROM support_chatwoot_delivery
              WHERE message_id = ? AND attempted_at IS NULL AND check_at = ? AND remote_message_id IS NULL
           )
             AND EXISTS (
               SELECT 1 FROM support_chatwoot_links WHERE ticket_id = support_tickets.id AND destination_blocked = 0
             )
        `
          )
          .bind(crypto.randomUUID(), now, pending.ticket_id, pending.id, now),
      ])
      return reset?.meta.changes === 1 ? 'queued' : 'idle'
    }
    if (remoteId === undefined && delivery.attempted_at === null) {
      remoteId = await reader.sendPlatformMessage(link, message, async () => {
        const result = await db
          .prepare(
            `
            UPDATE support_chatwoot_delivery SET attempted_at = ?, check_at = ?
             WHERE message_id = ? AND attempted_at IS NULL AND remote_message_id IS NULL
               AND check_at <= ?
               AND EXISTS (
                 SELECT 1 FROM support_chatwoot_links WHERE ticket_id = ? AND destination_blocked = 0
               )
          `
          )
          .bind(now, now + RECOVERY_DELAY, pending.id, now, pending.ticket_id)
          .run()
        attempted = result.meta.changes === 1
        return attempted
      })
    }
  } catch (error) {
    if (error instanceof ChatwootDestinationChanged) {
      await holdChatwootLink(db, link)
      return 'held'
    }
    if (attempted && error instanceof ChatwootRateLimit) {
      await db
        .prepare(
          `
        UPDATE support_chatwoot_delivery SET attempted_at = NULL, check_at = ?
         WHERE message_id = ? AND attempted_at = ? AND remote_message_id IS NULL
      `
        )
        .bind(
          Math.max(now + RECOVERY_DELAY, error.retryAt ?? 0),
          pending.id,
          now
        )
        .run()
      return 'rate-limited'
    }
    await delayCheck(db, pending.id, now)
    throw error
  }

  if (remoteId === undefined) {
    await delayCheck(db, pending.id, now)
    return 'awaiting-receipt'
  }
  const receipt = await db
    .prepare(
      `
    UPDATE support_chatwoot_delivery SET remote_message_id = ?
     WHERE message_id = ? AND remote_message_id IS NULL
       AND EXISTS (
         SELECT 1 FROM support_chatwoot_links WHERE ticket_id = ? AND destination_blocked = 0
       )
  `
    )
    .bind(remoteId, pending.id, pending.ticket_id)
    .run()
  return receipt.meta.changes ? 'delivered' : 'idle'
}

function platformMessage(
  pending: PendingMessage
): Omit<ChatwootPlatformMessage, 'sourceId'> {
  if (!pending.channel)
    return {
      text: pending.body,
      direction: pending.author_kind === 'staff' ? 'outgoing' : 'incoming',
    }
  const label =
    pending.author_kind === 'agent'
      ? 'OpenClaw'
      : pending.author_kind === 'staff'
        ? 'Arc Forge Support'
        : 'Customer'
  // The customer already sees their message in Platform. Give staff the
  // context in Chatwoot without sending the customer a second copy.
  return {
    text: `${label} replied in Platform Support:\n\n${pending.body}`,
    direction: 'outgoing',
    noteChannel: pending.channel,
  }
}

async function delayCheck(db: ConsoleDb, messageId: number, now: number) {
  await db
    .prepare(
      `
    UPDATE support_chatwoot_delivery SET check_at = ?
     WHERE message_id = ? AND remote_message_id IS NULL AND check_at < ?
  `
    )
    .bind(now + RECOVERY_DELAY, messageId, now + RECOVERY_DELAY)
    .run()
}
