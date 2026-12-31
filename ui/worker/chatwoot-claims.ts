import { HttpError } from './authz'
import {
  ChatwootApiError,
  chatwootExternalChannel,
  createChatwootReader,
} from './chatwoot-api'
import { chatwootBridgeScope } from './chatwoot-inbound'
import {
  chatwootProvisionConfig,
  type ChatwootProvisionEnv,
} from './chatwoot-provision'
import type { ConsoleDb } from './db'
import { newTicketId } from './support-tickets'

type Reader = ReturnType<typeof createChatwootReader>
type Channel = 'email' | 'sms'
type Claim = {
  account_id: number
  inbox_id: number
  conversation_id: number
  contact_id: number
  channel: Channel
  address_proof: string | null
}

const CODE = /^[a-f0-9]{32}$/
const LIFETIME = 24 * 60 * 60_000

export function chatwootClaimsConfig(env: ChatwootProvisionEnv) {
  const scope = chatwootBridgeScope(env)
  const origin = env.CHATWOOT_BRIDGE_URL
  const token = env.CHATWOOT_BRIDGE_API_TOKEN
  if (!scope || !origin || !token || !env.CHATWOOT_WEBHOOK_SECRET) return
  return {
    ...scope,
    platformInboxId: Number(env.CHATWOOT_BRIDGE_PLATFORM_INBOX_ID),
    provision: chatwootProvisionConfig(env),
    reader: createChatwootReader({
      ...scope,
      origin,
      token,
      destinationKey: env.CHATWOOT_BRIDGE_DESTINATION_KEY,
    }),
  }
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  )
}

async function digest(code: string) {
  return hex(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))
    )
  )
}

function unavailable() {
  return new HttpError(
    404,
    'Support code is invalid, expired, or already used.'
  )
}

export async function issueChatwootClaim(
  db: ConsoleDb,
  reader: Reader,
  ref: Parameters<Reader['conversation']>[0],
  now = Date.now()
) {
  const current = await reader.conversation(ref).catch((error: unknown) => {
    if (error instanceof ChatwootApiError && [400, 404].includes(error.status))
      throw new HttpError(404, 'Support conversation was not found.')
    throw error
  })
  const channel = chatwootExternalChannel(current.channel)
  if (!channel) throw new HttpError(400, 'Pick an email or SMS conversation.')
  if (!current.externalAddress)
    throw new HttpError(
      400,
      'This conversation has no contact address for the selected channel.'
    )
  if (!(await reader.destinationProof(ref, current)))
    throw new ChatwootApiError(
      503,
      'Support linking is temporarily unavailable.'
    )
  const code = hex(crypto.getRandomValues(new Uint8Array(16)))
  const issued = await db
    .prepare(
      `
      INSERT INTO support_chatwoot_claims
        (account_id, inbox_id, conversation_id, contact_id, channel, code_digest, address_proof, expires_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM support_chatwoot_links WHERE account_id = ? AND conversation_id = ?
       )
      ON CONFLICT (account_id, conversation_id) DO UPDATE SET
        inbox_id = excluded.inbox_id, contact_id = excluded.contact_id,
        channel = excluded.channel, code_digest = excluded.code_digest, address_proof = excluded.address_proof,
        expires_at = excluded.expires_at
      WHERE support_chatwoot_claims.claimed_ticket_id IS NULL
    `
    )
    .bind(
      ref.accountId,
      current.inboxId,
      ref.conversationId,
      current.contactId,
      channel,
      await digest(code),
      await digest(JSON.stringify([code, current.externalAddress])),
      now + LIFETIME,
      ref.accountId,
      ref.conversationId
    )
    .run()
  if (issued.meta.changes !== 1)
    throw new HttpError(400, 'This conversation is already linked.')
  return { code, channel, expiresAt: now + LIFETIME }
}

/** The route must authorize the signed-in person on the selected account first. */
export async function claimChatwootTicket(
  db: ConsoleDb,
  reader: Reader,
  input: { code: string; account: string; uid: string; name: string },
  now = Date.now()
) {
  const code = input.code.trim().toLowerCase()
  if (!CODE.test(code)) throw unavailable()
  const codeDigest = await digest(code)
  const stored = await db
    .prepare(
      `
      SELECT account_id, inbox_id, conversation_id, contact_id, channel, address_proof
        FROM support_chatwoot_claims
       WHERE code_digest = ? AND expires_at > ? AND claimed_ticket_id IS NULL
    `
    )
    .bind(codeDigest, now)
    .first<Claim>()
  if (!stored) throw unavailable()

  const ref = {
    accountId: stored.account_id,
    inboxId: stored.inbox_id,
    conversationId: stored.conversation_id,
  }
  const current = await reader.conversation(ref).catch((error: unknown) => {
    if (error instanceof ChatwootApiError && [400, 404].includes(error.status))
      throw unavailable()
    throw error
  })
  if (
    current.contactId !== stored.contact_id ||
    chatwootExternalChannel(current.channel) !== stored.channel ||
    !current.externalAddress ||
    stored.address_proof !==
      (await digest(JSON.stringify([code, current.externalAddress])))
  )
    throw unavailable()
  const destinationProof = await reader.destinationProof(ref, current)
  if (!destinationProof)
    throw new ChatwootApiError(
      503,
      'Support linking is temporarily unavailable.'
    )
  if (stored.channel === 'email') {
    const confirmed = await reader
      .hasEmailClaimReply(
        { ...ref, contactId: current.contactId, destinationProof },
        current.externalAddress,
        code
      )
      .catch((error: unknown) => {
        if (
          error instanceof ChatwootApiError &&
          [400, 404, 409].includes(error.status)
        )
          throw unavailable()
        throw error
      })
    if (!confirmed) throw unavailable()
  }
  const ticket = newTicketId()
  const claimedAt = Math.max(now, Date.now())
  const title =
    stored.channel === 'email'
      ? current.emailSubject || 'Email support request'
      : 'SMS support request'
  const [take] = await db.batch([
    db
      .prepare(
        `
      UPDATE support_chatwoot_claims SET claimed_ticket_id = ?, address_proof = NULL
       WHERE code_digest = ? AND expires_at > ? AND claimed_ticket_id IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM support_chatwoot_links
            WHERE account_id = ? AND conversation_id = ?
         )
    `
      )
      .bind(ticket, codeDigest, claimedAt, ref.accountId, ref.conversationId),
    db
      .prepare(
        `
      INSERT INTO support_tickets
        (id, account_id, title, state, opened_by, opened_name, source, created_at, updated_at, request_channel)
      SELECT ?, ?, ?, ?, ?, ?, 'console', ?, ?, channel
        FROM support_chatwoot_claims WHERE code_digest = ? AND claimed_ticket_id = ?
    `
      )
      .bind(
        ticket,
        input.account,
        title,
        current.state,
        input.uid,
        input.name,
        claimedAt,
        claimedAt,
        codeDigest,
        ticket
      ),
    db
      .prepare(
        `
      INSERT INTO support_chatwoot_links
        (ticket_id, account_id, inbox_id, conversation_id, contact_id, destination_proof)
      SELECT claimed_ticket_id, account_id, inbox_id, conversation_id, contact_id, ?
        FROM support_chatwoot_claims WHERE code_digest = ? AND claimed_ticket_id = ?
    `
      )
      .bind(destinationProof, codeDigest, ticket),
    db
      .prepare(
        `
      INSERT INTO support_chatwoot_inbound
        (account_id, inbox_id, conversation_id, revision, available_at)
      SELECT account_id, inbox_id, conversation_id, ?, ? FROM support_chatwoot_claims
       WHERE code_digest = ? AND claimed_ticket_id = ?
      ON CONFLICT (account_id, inbox_id, conversation_id) DO UPDATE SET
        revision = excluded.revision, available_at = excluded.available_at
    `
      )
      .bind(crypto.randomUUID(), claimedAt, codeDigest, ticket),
  ])
  if (take?.meta.changes !== 1) throw unavailable()
  return { id: ticket }
}
