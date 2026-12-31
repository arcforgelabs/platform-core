import {
  ChatwootDestinationChanged,
  platformContactIdentifier,
  type createChatwootReader,
} from './chatwoot-api'
import {
  CHATWOOT_REVIEW_DELAY,
  chatwootBridgeScope,
  enqueueChatwootConversation,
} from './chatwoot-inbound'
import { holdChatwootLink } from './chatwoot-links'
import type { ChatwootProvisionEnv } from './chatwoot-provision'
import type { ConsoleDb } from './db'
import type { TicketState } from './support-tickets'

type Reader = ReturnType<typeof createChatwootReader>
type Scope = NonNullable<ReturnType<typeof chatwootBridgeScope>>
const LEASE_DURATION = 120_000
const RETRY_DELAY = 60_000

export function chatwootStatusConfigured(env: ChatwootProvisionEnv) {
  return Boolean(
    env.CHATWOOT_BRIDGE_URL &&
    env.CHATWOOT_BRIDGE_API_TOKEN &&
    env.CHATWOOT_WEBHOOK_SECRET &&
    chatwootBridgeScope(env)
  )
}

export async function processChatwootStatus(
  db: ConsoleDb,
  reader: Reader,
  scope: Scope,
  platformInboxId: number,
  now = Date.now()
) {
  const lease = crypto.randomUUID()
  const inboxes = [...scope.inboxIds]
  const unleased =
    '(chatwoot_status_lease_until IS NULL OR chatwoot_status_lease_until <= ?)'
  const claimed = await db
    .prepare(
      `
      UPDATE support_tickets
         SET chatwoot_status_lease = ?, chatwoot_status_lease_until = ?
       WHERE id = (
         SELECT t.id FROM support_tickets t JOIN support_chatwoot_links l ON l.ticket_id = t.id
          WHERE l.account_id = ? AND l.inbox_id IN (${inboxes.map(() => '?').join(', ')})
            AND l.destination_blocked = 0
            AND chatwoot_status_revision IS NOT NULL AND chatwoot_status_check_at <= ?
            AND ${unleased}
            AND ((l.inbox_id <> ? AND NOT EXISTS (
              SELECT 1 FROM support_chatwoot_claims c WHERE c.account_id = l.account_id
                AND c.inbox_id = l.inbox_id AND c.conversation_id = l.conversation_id
                AND c.contact_id = l.contact_id AND c.claimed_ticket_id = t.id
            )) OR NOT EXISTS (
              SELECT 1 FROM support_messages m
                LEFT JOIN support_chatwoot_delivery d ON d.message_id = m.id
               WHERE m.ticket_id = t.id AND m.chatwoot_message_id IS NULL
                 AND d.remote_message_id IS NULL
                 AND (d.attempted_at IS NULL OR d.attempted_at > ?)
            ))
          ORDER BY chatwoot_status_check_at, t.id LIMIT 1
       ) AND ${unleased}
         AND chatwoot_status_revision IS NOT NULL AND chatwoot_status_check_at <= ?
      RETURNING id, state, chatwoot_status_revision AS revision
    `
    )
    .bind(
      lease,
      now + LEASE_DURATION,
      scope.accountId,
      ...inboxes,
      now,
      now,
      scope.inboxIds.has(platformInboxId) ? platformInboxId : 0,
      now - CHATWOOT_REVIEW_DELAY,
      now,
      now
    )
    .first<{ id: string; state: TicketState; revision: string }>()
  if (!claimed) return 'idle'

  const current =
    'id = ? AND chatwoot_status_lease = ? AND chatwoot_status_revision = ?'
  const currentArgs = [claimed.id, lease, claimed.revision]
  const release = (nextCheck: number | null) =>
    db
      .prepare(
        `
      UPDATE support_tickets
         SET chatwoot_status_revision =
               CASE WHEN chatwoot_status_revision = ? AND ? = 1
                    THEN NULL ELSE chatwoot_status_revision END,
             chatwoot_status_check_at =
               CASE WHEN chatwoot_status_revision = ? THEN ? ELSE chatwoot_status_check_at END,
             chatwoot_status_lease = NULL, chatwoot_status_lease_until = NULL
       WHERE id = ? AND chatwoot_status_lease = ?
    `
      )
      .bind(
        claimed.revision,
        nextCheck === null ? 1 : 0,
        claimed.revision,
        nextCheck,
        claimed.id,
        lease
      )

  let link: Parameters<Reader['setPlatformStatus']>[0] | null = null
  try {
    const identity = await db
      .prepare(
        `
        SELECT l.account_id AS "accountId", l.inbox_id AS "inboxId",
               l.conversation_id AS "conversationId", l.contact_id AS "contactId",
               l.destination_proof AS "destinationProof", t.account_id AS "platformAccount",
               t.opened_by AS "openedBy"
          FROM support_chatwoot_links l JOIN support_tickets t ON t.id = l.ticket_id
         WHERE l.ticket_id = ? AND l.destination_blocked = 0
      `
      )
      .bind(claimed.id)
      .first<
        Parameters<Reader['setPlatformStatus']>[0] & {
          platformAccount: string
          openedBy: string
        }
      >()
    if (identity) {
      const { platformAccount, openedBy, ...ref } = identity
      link = {
        ...ref,
        expectedIdentifier: ref.destinationProof
          ? undefined
          : await platformContactIdentifier(platformAccount, openedBy),
      }
    }
    const confirmed =
      link &&
      (await reader.setPlatformStatus(link, claimed.state, async () =>
        Boolean(
          await db
            .prepare(
              `
          SELECT 1 FROM support_tickets WHERE ${current} AND chatwoot_status_lease_until > ?
           AND EXISTS (
             SELECT 1 FROM support_chatwoot_links WHERE ticket_id = support_tickets.id AND destination_blocked = 0
           )
        `
            )
            .bind(...currentArgs, Math.max(now, Date.now()))
            .first()
        )
      ))
    if (!link || !confirmed) {
      await release(now + RETRY_DELAY).run()
      return 'superseded'
    }
    // Lock the ticket before updating its link, in the same order as inbound reconciliation.
    await db.batch([
      db
        .prepare(
          `
        UPDATE support_tickets SET chatwoot_status_lease = chatwoot_status_lease
         WHERE ${current}
      `
        )
        .bind(...currentArgs),
      db
        .prepare(
          `
        UPDATE support_chatwoot_links SET remote_status_updated_at = ?
         WHERE ticket_id = ? AND destination_blocked = 0
           AND (remote_status_updated_at IS NULL OR remote_status_updated_at < ?)
           AND EXISTS (SELECT 1 FROM support_tickets WHERE ${current})
      `
        )
        .bind(
          confirmed.updatedAt,
          claimed.id,
          confirmed.updatedAt,
          ...currentArgs
        ),
      release(null),
    ])
    // Recheck after clearing the local revision in case a newer desk update
    // reached inbound reconciliation while the local revision held priority.
    await enqueueChatwootConversation(db, link)
    return 'synced'
  } catch (error) {
    if (link && error instanceof ChatwootDestinationChanged) {
      await holdChatwootLink(db, link)
      await release(null).run()
      return 'held'
    }
    await release(now + RETRY_DELAY).run()
    throw error
  }
}
