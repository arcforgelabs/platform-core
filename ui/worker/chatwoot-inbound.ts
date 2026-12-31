import {
  ChatwootWebhookError,
  receiveChatwootWebhook,
  type ChatwootSyncHint,
} from './chatwoot-webhook'
import type { ConsoleDb } from './db'
import { json } from './routes/context'

export const CHATWOOT_REVIEW_DELAY = 15 * 60_000
export const CHATWOOT_RECONCILE_INTERVAL = 15 * 60_000
const WEBHOOK_RECEIPT_LIFETIME = 24 * 60 * 60_000

export type ChatwootInboundEnv = {
  CHATWOOT_WEBHOOK_SECRET?: string
  CHATWOOT_BRIDGE_ACCOUNT_ID?: string
  CHATWOOT_BRIDGE_INBOX_IDS?: string
}

export type ClaimedConversation = ChatwootSyncHint & {
  leaseToken: string
  revision: string
}

function referenceValues(ref: ChatwootSyncHint) {
  return [ref.accountId, ref.inboxId, ref.conversationId]
}

export async function enqueueChatwootConversation(
  db: ConsoleDb,
  ref: ChatwootSyncHint,
  now = Date.now()
) {
  await db
    .prepare(
      `
    INSERT INTO support_chatwoot_inbound (
      account_id, inbox_id, conversation_id, revision, available_at
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (account_id, inbox_id, conversation_id) DO UPDATE SET
      revision = excluded.revision, available_at = excluded.available_at
  `
    )
    .bind(...referenceValues(ref), crypto.randomUUID(), now)
    .run()
}

async function queueWebhook(
  db: ConsoleDb,
  ref: ChatwootSyncHint & { receipt: string; deliveryReceipt?: string },
  now: number
) {
  const revision = crypto.randomUUID()
  const keys = ref.deliveryReceipt
    ? [ref.receipt, ref.deliveryReceipt]
    : [ref.receipt]
  const receipt = db.prepare(`
    INSERT INTO support_chatwoot_webhook_receipts (receipt, revision, expires_at)
    VALUES (?, ?, ?)
    ON CONFLICT (receipt) DO UPDATE SET revision = excluded.revision, expires_at = excluded.expires_at
    WHERE support_chatwoot_webhook_receipts.expires_at <= ?
  `)
  await db.batch([
    ...keys.map((key) =>
      receipt.bind(key, revision, now + WEBHOOK_RECEIPT_LIFETIME, now)
    ),
    db
      .prepare(
        `
        INSERT INTO support_chatwoot_inbound (account_id, inbox_id, conversation_id, revision, available_at)
        SELECT ?, ?, ?, revision, ? FROM support_chatwoot_webhook_receipts WHERE receipt = ? AND revision = ?
          AND EXISTS (SELECT 1 FROM support_chatwoot_webhook_receipts WHERE receipt = ? AND revision = ?)
        ON CONFLICT (account_id, inbox_id, conversation_id) DO UPDATE SET
          revision = excluded.revision, available_at = excluded.available_at
      `
      )
      .bind(
        ...referenceValues(ref),
        now,
        ref.receipt,
        revision,
        ref.deliveryReceipt ?? ref.receipt,
        revision
      ),
  ])
}

export async function pruneChatwootWebhookReceipts(
  db: ConsoleDb,
  now = Date.now()
) {
  await db
    .prepare(
      `
    DELETE FROM support_chatwoot_webhook_receipts
     WHERE receipt IN (
       SELECT receipt FROM support_chatwoot_webhook_receipts
        WHERE expires_at <= ? ORDER BY expires_at LIMIT 500
     ) AND expires_at <= ?
  `
    )
    .bind(now, now)
    .run()
}

/** Schedule one known conversation when the webhook queue has spare capacity. */
export async function enqueueChatwootRecheck(
  db: ConsoleDb,
  scope: { accountId: number; inboxIds: ReadonlySet<number> },
  now = Date.now()
) {
  const inboxes = [...scope.inboxIds]
  if (!inboxes.length) return false
  const result = await db
    .prepare(
      `
      INSERT INTO support_chatwoot_inbound (account_id, inbox_id, conversation_id, revision, available_at)
      SELECT l.account_id, l.inbox_id, l.conversation_id, ?, ?
        FROM support_chatwoot_links l
       WHERE l.account_id = ? AND l.reconcile_after <= ? AND l.destination_blocked = 0
         AND l.inbox_id IN (${inboxes.map(() => '?').join(', ')})
         AND NOT EXISTS (
           SELECT 1 FROM support_chatwoot_inbound q
            WHERE q.account_id = l.account_id AND q.inbox_id = l.inbox_id
              AND q.conversation_id = l.conversation_id
         )
       ORDER BY l.reconcile_after, l.inbox_id, l.conversation_id LIMIT 1
      ON CONFLICT (account_id, inbox_id, conversation_id) DO NOTHING
    `
    )
    .bind(crypto.randomUUID(), now, scope.accountId, now, ...inboxes)
    .run()
  return result.meta.changes === 1
}

/** Multiple workers can claim jobs, but only one can hold each live lease. */
export async function claimChatwootConversation(
  db: ConsoleDb,
  now = Date.now(),
  leaseMs = 120_000
): Promise<ClaimedConversation | null> {
  const leaseToken = crypto.randomUUID()
  const row = await db
    .prepare(
      `
    UPDATE support_chatwoot_inbound
       SET lease_token = ?, lease_until = ?
     WHERE (account_id, inbox_id, conversation_id) = (
       SELECT account_id, inbox_id, conversation_id
         FROM support_chatwoot_inbound
        WHERE available_at <= ? AND (lease_until IS NULL OR lease_until <= ?)
        ORDER BY available_at, account_id, inbox_id, conversation_id
        LIMIT 1
     )
       AND available_at <= ? AND (lease_until IS NULL OR lease_until <= ?)
    RETURNING account_id, inbox_id, conversation_id, revision
  `
    )
    .bind(leaseToken, now + leaseMs, now, now, now, now)
    .first<{
      account_id: number
      inbox_id: number
      conversation_id: number
      revision: string
    }>()
  if (!row) return null
  return {
    accountId: row.account_id,
    inboxId: row.inbox_id,
    conversationId: row.conversation_id,
    revision: row.revision,
    leaseToken,
  }
}

/** Acknowledge only the revision that was processed. Release a newer signal. */
export async function completeChatwootConversation(
  db: ConsoleDb,
  claim: ClaimedConversation
) {
  await db.batch([
    db
      .prepare(
        `
      DELETE FROM support_chatwoot_inbound
       WHERE account_id = ? AND inbox_id = ? AND conversation_id = ?
         AND lease_token = ? AND revision = ?
    `
      )
      .bind(...referenceValues(claim), claim.leaseToken, claim.revision),
    db
      .prepare(
        `
      UPDATE support_chatwoot_inbound SET lease_token = NULL, lease_until = NULL
       WHERE account_id = ? AND inbox_id = ? AND conversation_id = ?
         AND lease_token = ?
    `
      )
      .bind(...referenceValues(claim), claim.leaseToken),
  ])
}

/** Back off the failed revision without delaying a newer signal. */
export async function retryChatwootConversation(
  db: ConsoleDb,
  claim: ClaimedConversation,
  availableAt: number
) {
  await db
    .prepare(
      `
    UPDATE support_chatwoot_inbound
       SET lease_token = NULL, lease_until = NULL,
           available_at = CASE WHEN revision = ? THEN ? ELSE available_at END
     WHERE account_id = ? AND inbox_id = ? AND conversation_id = ?
       AND lease_token = ?
  `
    )
    .bind(
      claim.revision,
      availableAt,
      ...referenceValues(claim),
      claim.leaseToken
    )
    .run()
}

function chatwootId(value: string): number | undefined {
  const id = Number(value)
  return /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(id)
    ? id
    : undefined
}

export function chatwootBridgeScope(env: ChatwootInboundEnv) {
  const accountId = chatwootId(env.CHATWOOT_BRIDGE_ACCOUNT_ID ?? '')
  const inboxIds = (env.CHATWOOT_BRIDGE_INBOX_IDS ?? '')
    .split(',')
    .map((id) => chatwootId(id.trim()))
  return accountId && inboxIds.every((id) => id !== undefined)
    ? { accountId, inboxIds: new Set(inboxIds) }
    : undefined
}

export async function handleChatwootInbound(
  request: Request,
  env: ChatwootInboundEnv,
  db: () => ConsoleDb | undefined,
  now = Date.now()
): Promise<Response> {
  const secret = env.CHATWOOT_WEBHOOK_SECRET
  const scope = chatwootBridgeScope(env)
  if (!secret || !scope) return json({ error: 'not found' }, 404)
  if (request.method !== 'POST')
    return json({ error: 'method not allowed' }, 405)

  try {
    const reference = await receiveChatwootWebhook(
      request,
      { secret, ...scope },
      Math.floor(now / 1000)
    )
    if (reference) {
      const queue = db()
      if (!queue) return json({ error: 'webhook temporarily unavailable' }, 503)
      await queueWebhook(queue, reference, now)
    }
    return new Response(null, { status: 204 })
  } catch (error) {
    if (error instanceof ChatwootWebhookError)
      return json({ error: error.message }, error.status)
    throw error
  }
}
