export class ChatwootWebhookError extends Error {
  constructor(
    readonly status: 400 | 401 | 413,
    message: string
  ) {
    super(message)
  }
}
// Store only a reconciliation hint. Fetch current Chatwoot state before
// copying messages or status so an old event cannot put a ticket back in
// an earlier state. The webhook never determines a Platform account link.
export type ChatwootSyncHint = {
  accountId: number
  inboxId: number
  conversationId: number
}

type WebhookConfig = {
  secret: string
  accountId: number
  inboxIds: ReadonlySet<number>
}

const CLOCK_SKEW_SECONDS = 300
const MAX_BODY_BYTES = 256 * 1024
const CONVERSATION_EVENTS = new Set([
  'conversation_created',
  'conversation_status_changed',
])
const encoder = new TextEncoder()
type VerifiedChatwootWebhook = ChatwootSyncHint & {
  receipt: string
  deliveryReceipt?: string
}

async function readBody(request: Request): Promise<Uint8Array<ArrayBuffer>> {
  if (!request.body) throw new ChatwootWebhookError(400, 'missing webhook body')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > MAX_BODY_BYTES) {
        await reader.cancel()
        throw new ChatwootWebhookError(413, 'webhook body too large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const body = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function id(value: unknown): number | undefined {
  const parsed =
    typeof value === 'string' && /^[1-9][0-9]*$/.test(value)
      ? Number(value)
      : value
  return typeof parsed === 'number' &&
    Number.isSafeInteger(parsed) &&
    parsed > 0
    ? parsed
    : undefined
}

function syncHint(
  payload: unknown,
  config: WebhookConfig
): ChatwootSyncHint | null {
  const event = record(payload)
  if (!event || typeof event.event !== 'string') return null

  const message =
    event.event === 'message_created' || event.event === 'message_updated'
  if (!message && !CONVERSATION_EVENTS.has(event.event)) return null
  if (event.event === 'message_created' && event.private !== false) return null

  const conversation = message ? record(event.conversation) : event
  if (!conversation) return null
  const account = id(record(event.account)?.id)
  const conversationAccount = id(conversation.account_id)
  const accountId = account ?? conversationAccount
  if (
    accountId !== config.accountId ||
    (conversationAccount !== undefined && accountId !== conversationAccount)
  )
    return null
  const inbox = id(record(event.inbox)?.id)
  const conversationInbox = id(conversation.inbox_id)
  const inboxId = inbox ?? conversationInbox
  if (
    !inboxId ||
    !config.inboxIds.has(inboxId) ||
    (conversationInbox !== undefined && inboxId !== conversationInbox)
  )
    return null
  const conversationId = id(conversation.display_id ?? conversation.id)
  return conversationId ? { accountId, inboxId, conversationId } : null
}

/** Verify Chatwoot's HMAC over the timestamp prefix and untouched body bytes. */
export async function receiveChatwootWebhook(
  request: Request,
  config: WebhookConfig,
  now = Math.floor(Date.now() / 1000)
): Promise<VerifiedChatwootWebhook | null> {
  const timestamp = request.headers.get('X-Chatwoot-Timestamp') ?? ''
  const signature = /^sha256=([a-f0-9]{64})$/.exec(
    request.headers.get('X-Chatwoot-Signature') ?? ''
  )?.[1]
  if (
    !config.secret ||
    !signature ||
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(now - Number(timestamp)) > CLOCK_SKEW_SECONDS
  )
    throw new ChatwootWebhookError(401, 'invalid webhook signature')

  const body = await readBody(request)
  const prefix = encoder.encode(`${timestamp}.`)
  const signed = new Uint8Array(prefix.length + body.length)
  signed.set(prefix)
  signed.set(body, prefix.length)
  const supplied = Uint8Array.from(signature.match(/../g)!, (pair) =>
    Number.parseInt(pair, 16)
  )
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(config.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify', 'sign']
  )
  if (!(await crypto.subtle.verify('HMAC', key, supplied, signed)))
    throw new ChatwootWebhookError(401, 'invalid webhook signature')

  let reference: ChatwootSyncHint | null
  try {
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: false,
    }).decode(body)
    reference = syncHint(JSON.parse(text) as unknown, config)
  } catch {
    throw new ChatwootWebhookError(400, 'invalid webhook body')
  }
  if (!reference) return null

  // The signature covers timestamp and body. The unsigned delivery ID can
  // only supplement it to recognize the same delivery re-signed by Chatwoot.
  const result = { ...reference, receipt: signature }
  const delivery = request.headers.get('X-Chatwoot-Delivery') ?? ''
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(delivery))
    return result
  const receiptPrefix = encoder.encode(
    `chatwoot-delivery-v1.${delivery.toLowerCase()}.`
  )
  const receiptBytes = new Uint8Array(receiptPrefix.length + body.length)
  receiptBytes.set(receiptPrefix)
  receiptBytes.set(body, receiptPrefix.length)
  const mac = await crypto.subtle.sign('HMAC', key, receiptBytes)
  const deliveryReceipt = Array.from(new Uint8Array(mac), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  return { ...result, deliveryReceipt }
}
