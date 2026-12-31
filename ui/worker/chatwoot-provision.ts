import {
  ChatwootRateLimit,
  platformContactIdentifier,
  type createChatwootReader,
} from './chatwoot-api'
import {
  CHATWOOT_REVIEW_DELAY,
  chatwootBridgeScope,
  type ChatwootInboundEnv,
} from './chatwoot-inbound'
import { linkChatwootTicket } from './chatwoot-links'
import type { ChatwootSyncHint } from './chatwoot-webhook'
import type { ConsoleDb } from './db'
import type { TicketState } from './support-tickets'

type Reader = ReturnType<typeof createChatwootReader>

export type ChatwootProvisionEnv = ChatwootInboundEnv & {
  CHATWOOT_BRIDGE_TITLE_MERGE?: string
  CHATWOOT_BRIDGE_URL?: string
  CHATWOOT_BRIDGE_API_TOKEN?: string
  CHATWOOT_BRIDGE_DESTINATION_KEY?: string
  CHATWOOT_BRIDGE_PLATFORM_INBOX_ID?: string
  CHATWOOT_BRIDGE_PLATFORM_IDENTITY_KEY?: string
}

type PendingTicket = {
  ticket_id: string
  ticket_ref: string
  contact_id: number | null
  attempted_at: number | null
  account_id: string
  opened_by: string
  opened_name: string
  title: string
  state: TicketState
}

const CHECK_DELAY = 60_000

export function chatwootProvisionConfig(env: ChatwootProvisionEnv) {
  const scope = chatwootBridgeScope(env)
  const inboxId = Number(env.CHATWOOT_BRIDGE_PLATFORM_INBOX_ID)
  const identityKey = env.CHATWOOT_BRIDGE_PLATFORM_IDENTITY_KEY
  return scope?.inboxIds.has(inboxId) &&
    env.CHATWOOT_BRIDGE_URL &&
    env.CHATWOOT_BRIDGE_API_TOKEN &&
    env.CHATWOOT_WEBHOOK_SECRET &&
    identityKey
    ? { inboxId, identityKey }
    : undefined
}

export async function processChatwootProvision(
  db: ConsoleDb,
  reader: Reader,
  config: { inboxId: number; identityKey: string },
  now = Date.now(),
  review?: { id: string; attemptedAt: number }
) {
  const reviewTicketId = review?.id ?? ''
  const ticket = await db
    .prepare(
      `
    SELECT p.ticket_id, p.ticket_ref, p.contact_id, p.attempted_at, t.account_id,
           t.opened_by, t.opened_name, t.title, t.state
      FROM support_chatwoot_provision p JOIN support_tickets t ON t.id = p.ticket_id
     WHERE ((? = '' AND p.check_at <= ?) OR
            (p.ticket_id = ? AND p.attempted_at = ? AND p.attempted_at <= ?))
       AND NOT EXISTS (SELECT 1 FROM support_chatwoot_links l WHERE l.ticket_id = p.ticket_id)
     ORDER BY p.check_at, p.ticket_id LIMIT 1
  `
    )
    .bind(
      reviewTicketId,
      now,
      reviewTicketId,
      review?.attemptedAt ?? 0,
      now - CHATWOOT_REVIEW_DELAY
    )
    .first<PendingTicket>()
  if (!ticket) return 'idle'
  const ticketId = ticket.ticket_id
  let attempted = false

  async function defer() {
    await db
      .prepare(
        `
      UPDATE support_chatwoot_provision SET check_at = ?
       WHERE ticket_id = ? AND check_at < ?
    `
      )
      .bind(now + CHECK_DELAY, ticketId, now + CHECK_DELAY)
      .run()
  }

  try {
    await reader.requirePlatformInbox(config.inboxId)
    const identifier = await platformContactIdentifier(
      ticket.account_id,
      ticket.opened_by
    )
    const contactId =
      ticket.contact_id ??
      (await reader.getPlatformContact(identifier, ticket.opened_name))
    const input = {
      inboxId: config.inboxId,
      contactId,
      identifier,
      reference: ticket.ticket_ref,
    }
    let conversation = ticket.contact_id
      ? await reader.findPlatformConversation(input)
      : undefined
    if (!conversation && reviewTicketId && ticket.attempted_at !== null) {
      const reset = await db
        .prepare(
          `
        UPDATE support_chatwoot_provision SET attempted_at = NULL, check_at = ?
         WHERE ticket_id = ? AND attempted_at = ?
           AND NOT EXISTS (SELECT 1 FROM support_chatwoot_links WHERE ticket_id = ?)
      `
        )
        .bind(now, ticketId, ticket.attempted_at, ticketId)
        .run()
      return reset.meta.changes === 1 ? 'queued' : 'idle'
    }
    if (!conversation && ticket.attempted_at === null) {
      conversation = await reader.createPlatformConversation(
        input,
        config.identityKey,
        ticket.title,
        ticket.state,
        async () => {
          const result = await db
            .prepare(
              `
            UPDATE support_chatwoot_provision SET attempted_at = ?, contact_id = ?, check_at = ?
             WHERE ticket_id = ? AND attempted_at IS NULL
               AND check_at <= ?
               AND NOT EXISTS (SELECT 1 FROM support_chatwoot_links l WHERE l.ticket_id = ?)
          `
            )
            .bind(
              now,
              contactId,
              now + CHECK_DELAY,
              ticket.ticket_id,
              now,
              ticket.ticket_id
            )
            .run()
          attempted = result.meta.changes === 1
          return attempted
        }
      )
    }
    if (!conversation) {
      await defer()
      return 'awaiting-receipt'
    }
    await linkChatwootTicket(
      db,
      conversation,
      { id: ticket.ticket_id, account: ticket.account_id },
      contactId
    )
    await db
      .prepare('DELETE FROM support_chatwoot_provision WHERE ticket_id = ?')
      .bind(ticket.ticket_id)
      .run()
    return 'linked'
  } catch (error) {
    if (attempted && error instanceof ChatwootRateLimit) {
      await db
        .prepare(
          `
        UPDATE support_chatwoot_provision SET attempted_at = NULL, check_at = ?
         WHERE ticket_id = ? AND attempted_at = ?
           AND NOT EXISTS (SELECT 1 FROM support_chatwoot_links WHERE ticket_id = ?)
      `
        )
        .bind(
          Math.max(now + CHECK_DELAY, error.retryAt ?? 0),
          ticketId,
          now,
          ticketId
        )
        .run()
      return 'rate-limited'
    }
    await defer()
    throw error
  }
}

/** Recover a lost creation receipt from an authenticated webhook's conversation. */
export async function restoreProvisionedConversation(
  db: ConsoleDb,
  reader: Reader,
  ref: ChatwootSyncHint
): Promise<boolean> {
  const candidate = await reader.provisionedReference(ref)
  if (!candidate) return false
  const ticket = await db
    .prepare(
      `
    SELECT p.ticket_id, t.account_id, t.opened_by
      FROM support_chatwoot_provision p JOIN support_tickets t ON t.id = p.ticket_id
     WHERE p.ticket_ref = ? AND p.contact_id = ?
  `
    )
    .bind(candidate.reference, candidate.contactId)
    .first<{
      ticket_id: string
      account_id: string
      opened_by: string
    }>()
  if (
    !ticket ||
    candidate.identifier !==
      (await platformContactIdentifier(ticket.account_id, ticket.opened_by))
  )
    return false
  await linkChatwootTicket(
    db,
    candidate,
    { id: ticket.ticket_id, account: ticket.account_id },
    candidate.contactId
  )
  await db
    .prepare('DELETE FROM support_chatwoot_provision WHERE ticket_id = ?')
    .bind(ticket.ticket_id)
    .run()
  return true
}
