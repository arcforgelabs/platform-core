import { supportNotices } from './account/support-notices'
import {
  ChatwootApiError,
  ChatwootDestinationChanged,
  createChatwootReader,
  platformContactIdentifier,
  readLinkedChatwootConversation,
} from './chatwoot-api'
import { processChatwootDelivery } from './chatwoot-delivery'
import {
  CHATWOOT_RECONCILE_INTERVAL,
  chatwootBridgeScope,
  claimChatwootConversation,
  completeChatwootConversation,
  enqueueChatwootRecheck,
  pruneChatwootWebhookReceipts,
  retryChatwootConversation,
  type ClaimedConversation,
} from './chatwoot-inbound'
import { holdChatwootLink } from './chatwoot-links'
import {
  chatwootProvisionConfig,
  processChatwootProvision,
  restoreProvisionedConversation,
  type ChatwootProvisionEnv,
} from './chatwoot-provision'
import {
  chatwootStatusConfigured,
  processChatwootStatus,
} from './chatwoot-status'
import type { ChatwootSyncHint } from './chatwoot-webhook'
import type { ConsoleDb } from './db'
import { importContactSeen } from './support-read'
import { acceptsClosedBy } from './support-tickets'

type Reader = ReturnType<typeof createChatwootReader>
type Snapshot = Awaited<ReturnType<typeof readLinkedChatwootConversation>>

export const CHATWOOT_INBOUND_CRON = '* * * * *'

type TicketLink = {
  ticket_id: string
  contact_id: number
  destination_proof: string | null
  destination_blocked: number
  platform_account: string
  opened_by: string
  title: string
  ticket_updated_at: number
}

function referenceValues(ref: ChatwootSyncHint) {
  return [ref.accountId, ref.inboxId, ref.conversationId]
}

async function findLink(db: ConsoleDb, ref: ChatwootSyncHint) {
  return db
    .prepare(
      `
    SELECT l.ticket_id, l.contact_id, l.destination_proof, l.destination_blocked,
           t.title, t.updated_at AS ticket_updated_at, t.account_id AS platform_account, t.opened_by
      FROM support_chatwoot_links l JOIN support_tickets t ON t.id = l.ticket_id
     WHERE l.account_id = ? AND l.inbox_id = ? AND l.conversation_id = ?
  `
    )
    .bind(...referenceValues(ref))
    .first<TicketLink>()
}

async function applySnapshot(
  db: ConsoleDb,
  claim: ClaimedConversation,
  link: TicketLink,
  snapshot: Snapshot,
  now: number
) {
  const currentLease = `
    account_id = ? AND inbox_id = ? AND conversation_id = ?
    AND lease_token = ? AND revision = ? AND lease_until > ?
  `
  const leaseArgs = [
    ...referenceValues(claim),
    claim.leaseToken,
    claim.revision,
    now,
  ]
  const hasLease = `EXISTS (SELECT 1 FROM support_chatwoot_inbound WHERE ${currentLease})`
  const applied = `EXISTS (
    SELECT 1 FROM support_chatwoot_links
     WHERE ticket_id = ? AND applied_revision = ? AND remote_updated_at = ?
       AND destination_blocked = 0
  ) AND ${hasLease}`
  const writeArgs = [
    link.ticket_id,
    claim.revision,
    snapshot.updatedAt,
    ...leaseArgs,
  ]
  const lastPublicMessageAt = snapshot.messages.reduce(
    (latest, message) => Math.max(latest, Math.round(message.createdAt * 1000)),
    0
  )

  // Chatwoot does not say who changed the status. Name the team on a new close,
  // keep a name already recorded here, and clear it on a reopen.
  const closing = snapshot.state === 'closed'
  const keep = (column: string, value: string) =>
    `, ${column} = ${closing ? `CASE WHEN state = 'closed' THEN ${column} ELSE ${value} END` : 'NULL'}`
  const closedBy = (await acceptsClosedBy(db))
    ? keep('closed_by_uid', "'chatwoot'") +
      keep('closed_by_name', "'Arc Forge Support'") +
      keep('closed_by_kind', "'staff'") +
      keep('closed_at', 'CAST(? AS BIGINT)')
    : ''

  await db.batch([
    // Hold the queue row through the batch so a new revision cannot interrupt
    // the write or make stale data eligible after an expired lease is reclaimed.
    db
      .prepare(
        `
      UPDATE support_chatwoot_inbound SET lease_until = lease_until WHERE ${currentLease}
    `
      )
      .bind(...leaseArgs),
    db
      .prepare(
        `
        UPDATE support_tickets SET updated_at = updated_at
         WHERE id = ? AND ${hasLease}
      `
      )
      .bind(link.ticket_id, ...leaseArgs),
    // Keep the ticket-to-link lock order used by outbound status writes.
    db
      .prepare(
        `
        UPDATE support_chatwoot_links SET destination_blocked = destination_blocked
         WHERE ticket_id = ? AND destination_blocked = 0 AND ${hasLease}
      `
      )
      .bind(link.ticket_id, ...leaseArgs),
    db
      .prepare(
        `
      UPDATE support_tickets SET state = ?, updated_at = ?${closedBy}
       WHERE id = ? AND updated_at = ? AND (state <> ? OR updated_at < ?)
         AND chatwoot_status_revision IS NULL
         AND EXISTS (
           SELECT 1 FROM support_chatwoot_links
            WHERE ticket_id = ? AND destination_blocked = 0
              AND (remote_status_updated_at IS NULL OR remote_status_updated_at <= ?)
         )
         AND ${hasLease}
    `
      )
      .bind(
        snapshot.state,
        now,
        ...(closedBy && closing ? [now] : []),
        link.ticket_id,
        link.ticket_updated_at,
        snapshot.state,
        lastPublicMessageAt,
        link.ticket_id,
        snapshot.updatedAt,
        ...leaseArgs
      ),
    db
      .prepare(
        `
        UPDATE support_chatwoot_links SET remote_status_updated_at = ?
         WHERE ticket_id = ? AND destination_blocked = 0
           AND (remote_status_updated_at IS NULL OR remote_status_updated_at < ?)
           AND EXISTS (
             SELECT 1 FROM support_tickets WHERE id = ? AND updated_at IN (?, ?)
               AND chatwoot_status_revision IS NULL
           ) AND ${hasLease}
      `
      )
      .bind(
        snapshot.updatedAt,
        link.ticket_id,
        snapshot.updatedAt,
        link.ticket_id,
        link.ticket_updated_at,
        now,
        ...leaseArgs
      ),
    db
      .prepare(
        `
        UPDATE support_chatwoot_links SET reconcile_after = ?
         WHERE ticket_id = ? AND contact_id = ? AND ${hasLease}
      `
      )
      .bind(
        now + CHATWOOT_RECONCILE_INTERVAL,
        link.ticket_id,
        link.contact_id,
        ...leaseArgs
      ),
    db
      .prepare(
        `
      UPDATE support_chatwoot_links SET remote_updated_at = ?, applied_revision = ?
       WHERE ticket_id = ? AND contact_id = ? AND destination_blocked = 0
         AND (remote_updated_at IS NULL OR remote_updated_at <= ?) AND ${hasLease}
    `
      )
      .bind(
        snapshot.updatedAt,
        claim.revision,
        link.ticket_id,
        link.contact_id,
        snapshot.updatedAt,
        ...leaseArgs
      ),
    ...snapshot.messages.map((message) =>
      db
        .prepare(
          `
        INSERT INTO support_messages
          (ticket_id, author_uid, author_name, author_kind, body, at,
           chatwoot_message_id, chatwoot_seen_revision)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${applied}
          AND NOT EXISTS (
            SELECT 1 FROM support_chatwoot_delivery d
              JOIN support_messages native ON native.id = d.message_id
             WHERE native.ticket_id = ?
               AND (
                 d.remote_message_id = ?
                 OR (d.source_id = ? AND native.body = ?
                     AND (CASE WHEN native.author_kind = 'staff'
                               THEN 'outgoing' ELSE 'incoming' END) = ?)
               )
          )
        ON CONFLICT (ticket_id, chatwoot_message_id) DO UPDATE SET
          body = excluded.body, chatwoot_seen_revision = excluded.chatwoot_seen_revision
      `
        )
        .bind(
          link.ticket_id,
          `chatwoot:${claim.accountId}:${claim.inboxId}`,
          message.direction === 'incoming' ? 'Customer' : 'Arc Forge Support',
          message.direction === 'incoming' ? 'customer' : 'staff',
          message.text,
          Math.round(message.createdAt * 1000),
          message.id,
          claim.revision,
          ...writeArgs,
          link.ticket_id,
          message.id,
          message.sourceId ?? null,
          message.text,
          message.direction
        )
    ),
    db
      .prepare(
        `
      DELETE FROM support_messages
       WHERE ticket_id = ? AND chatwoot_message_id IS NOT NULL
         AND chatwoot_seen_revision <> ?
         AND ${applied}
    `
      )
      .bind(link.ticket_id, claim.revision, ...writeArgs),
  ])
}

export async function processChatwootInbound(
  db: ConsoleDb,
  reader: Reader,
  platformInboxId?: number,
  syncTitles = false
) {
  const claim = await claimChatwootConversation(db)
  if (!claim) return 'idle'
  try {
    const link = await findLink(db, claim)
    if (!link) {
      if (
        claim.inboxId === platformInboxId &&
        (await restoreProvisionedConversation(db, reader, claim))
      ) {
        await completeChatwootConversation(db, claim)
        return 'linked'
      }
      // Keep unmatched conversations available for staff association.
      await retryChatwootConversation(db, claim, Date.now() + 15 * 60_000)
      return 'unmatched'
    }
    if (link.destination_blocked) {
      await completeChatwootConversation(db, claim)
      return 'held'
    }
    const destination = {
      ...claim,
      contactId: link.contact_id,
      destinationProof: link.destination_proof,
      expectedIdentifier: link.destination_proof
        ? undefined
        : await platformContactIdentifier(
            link.platform_account,
            link.opened_by
          ),
    }
    const snapshot = await readLinkedChatwootConversation(reader, destination)
    await applySnapshot(db, claim, link, snapshot, Date.now())
    if (
      claim.inboxId === platformInboxId &&
      snapshot.channel === 'Channel::Api' &&
      snapshot.contactLastSeen
    )
      await importContactSeen(
        db,
        link.ticket_id,
        link.opened_by,
        snapshot.contactLastSeen
      )
    if (
      syncTitles &&
      claim.inboxId === platformInboxId &&
      destination.expectedIdentifier &&
      snapshot.channel === 'Channel::Api' &&
      snapshot.platformTitle !== link.title
    ) {
      // A rename or relink during the network round trip supersedes this write.
      await reader.syncPlatformTitle(destination, link.title, async () =>
        Boolean(
          await db
            .prepare(
              `
        SELECT 1 FROM support_chatwoot_inbound q
        JOIN support_chatwoot_links l ON l.account_id=q.account_id AND l.inbox_id=q.inbox_id AND l.conversation_id=q.conversation_id
        JOIN support_tickets t ON t.id=l.ticket_id
        WHERE q.account_id=? AND q.inbox_id=? AND q.conversation_id=? AND q.revision=? AND q.lease_token=? AND q.lease_until>?
        AND l.destination_blocked=0 AND l.contact_id=? AND l.destination_proof IS NULL
        AND t.id=? AND t.account_id=? AND t.opened_by=? AND t.title=?
      `
            )
            .bind(
              ...referenceValues(claim),
              claim.revision,
              claim.leaseToken,
              Date.now(),
              link.contact_id,
              link.ticket_id,
              link.platform_account,
              link.opened_by,
              link.title
            )
            .first()
        )
      )
    }
    await completeChatwootConversation(db, claim)
    return 'processed'
  } catch (error) {
    if (error instanceof ChatwootDestinationChanged) {
      await holdChatwootLink(db, claim)
      await completeChatwootConversation(db, claim)
      return 'held'
    }
    const delay =
      error instanceof ChatwootApiError && error.status === 409
        ? 60_000
        : 5 * 60_000
    await retryChatwootConversation(db, claim, Date.now() + delay)
    throw error
  }
}

export async function flushChatwootInbound(
  env: ChatwootProvisionEnv,
  db: ConsoleDb,
  // Supplied only by the scheduled release adapter after migration,
  // verified destinations and provider approval. Never taken from payloads.
  notices?: Omit<Parameters<typeof supportNotices>[0], 'db'>
) {
  // Run independently of the connector so native replies still work
  // during a desk outage. Never retry ambiguous provider calls.
  const outcomes = await Promise.allSettled([
    flushBridge(env, db),
    (async () => {
      if (!notices?.enabled) return
      const lane = supportNotices({ ...notices, db })
      await lane.drain()
      await lane.publish()
    })(),
  ])
  for (const outcome of outcomes)
    if (outcome.status === 'rejected') throw outcome.reason
}

async function flushBridge(env: ChatwootProvisionEnv, db: ConsoleDb) {
  const scope = chatwootBridgeScope(env)
  const origin = env.CHATWOOT_BRIDGE_URL
  const token = env.CHATWOOT_BRIDGE_API_TOKEN
  if (!scope || !origin || !token) return
  const reader = createChatwootReader({
    ...scope,
    origin,
    token,
    destinationKey: env.CHATWOOT_BRIDGE_DESTINATION_KEY,
  })
  const platformInbox = Number(env.CHATWOOT_BRIDGE_PLATFORM_INBOX_ID)
  const provision = chatwootProvisionConfig(env)
  const syncTitles = env.CHATWOOT_BRIDGE_TITLE_MERGE === 'true'
  const syncToDesk = chatwootStatusConfigured(env)
  const outcomes = await Promise.allSettled([
    pruneChatwootWebhookReceipts(db),
    (async () => {
      const result = await processChatwootInbound(
        db,
        reader,
        provision?.inboxId,
        syncTitles
      )
      if (
        result === 'idle' &&
        syncToDesk &&
        (await enqueueChatwootRecheck(db, scope))
      )
        await processChatwootInbound(db, reader, provision?.inboxId, syncTitles)
    })(),
    syncToDesk
      ? processChatwootDelivery(db, reader, scope, platformInbox)
      : undefined,
    provision ? processChatwootProvision(db, reader, provision) : undefined,
    syncToDesk
      ? processChatwootStatus(db, reader, scope, platformInbox)
      : undefined,
  ])
  for (const result of outcomes)
    if (result.status === 'rejected') throw result.reason
}
