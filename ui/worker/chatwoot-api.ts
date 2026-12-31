import type { ChatwootSyncHint } from './chatwoot-webhook'
import { deskOrigin, hmac } from './support-desk'
import { findGuide } from './support-guides'
import { decodeImage } from './support-image'
import { TITLE_MAX, type TicketState } from './support-tickets'

export type ChatwootConversation = {
  inboxId: number
  state: TicketState
  updatedAt: number
  lastMessageAt: number | null
  contactId: number
  verifiedIdentifier: string | null
  channel: string | null
  externalAddress?: string
  contactLastSeen?: number
  platformTitle?: string
  emailSubject?: string
}

export type ChatwootPublicMessage = {
  staffName?: string
  staffId?: number
  id: number
  direction: 'incoming' | 'outgoing'
  text: string
  createdAt: number
  hasImage?: boolean
  // The one ordinary file on a message, such as a PDF.
  file?: { size: number; url: string }
  sourceId?: string
}

type ChatwootMessagePage = {
  messages: ChatwootPublicMessage[]
  before: number | null
  unsafeClaimReply?: boolean
  forwardedMessageIds?: number[]
}

type EmailAudience = { address: string; linkCode?: string }

function emailAddresses(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) =>
        typeof item === 'string' ? item.trim().toLowerCase() : ''
      )
    : []
}

function emptyEmailRecipients(value: unknown) {
  return value == null || (Array.isArray(value) && value.length === 0)
}

function matchesEmailAudience(
  row: Record<string, unknown>,
  message: ChatwootPublicMessage,
  audience: EmailAudience
) {
  const attributes = object(row.content_attributes ?? {})
  if (message.direction === 'incoming') {
    const from = emailAddresses(object(attributes.email ?? {}).from)
    return (
      !audience.linkCode && from.length === 1 && from[0] === audience.address
    )
  }
  const to = emailAddresses(attributes.to_emails)
  if (!audience.linkCode)
    return [
      ...to,
      ...emailAddresses(attributes.cc_emails),
      ...emailAddresses(attributes.bcc_emails),
    ].includes(audience.address)
  return (
    to.length === 1 &&
    to[0] === audience.address &&
    emptyEmailRecipients(attributes.cc_emails) &&
    emptyEmailRecipients(attributes.bcc_emails)
  )
}

type LinkedChatwootConversation = ChatwootSyncHint & {
  contactId: number
  destinationProof?: string | null
  expectedIdentifier?: string
}
type ConversationAddress = Omit<ChatwootSyncHint, 'inboxId'> & {
  inboxId?: number
}

export type ChatwootPlatformMessage = {
  image?: string
  file?: { name: string; data: Blob }
  sourceId: string
  text: string
  direction: 'incoming' | 'outgoing'
  noteChannel?: 'email' | 'sms'
}

const PLATFORM_SOURCE =
  /^arcforge-message:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const PLATFORM_TICKET =
  /^arcforge-ticket:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const PLATFORM_CONTACT = /^arcforge-[a-f0-9]{64}$/

export async function platformContactIdentifier(
  account: string,
  openedBy: string
) {
  const encoded = new TextEncoder().encode(JSON.stringify([account, openedBy]))
  const digest = await crypto.subtle.digest('SHA-256', encoded)
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  return `arcforge-${hex}`
}

type PlatformConversationRequest = {
  agent?: { id: string; name: string }
  inboxId: number
  contactId: number
  identifier: string
  reference: string
}

type Config = {
  origin: string
  token: string
  accountId: number
  inboxIds: ReadonlySet<number>
  destinationKey?: string
}

export class ChatwootApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export class ChatwootDestinationChanged extends ChatwootApiError {
  constructor(message = 'Chatwoot delivery destination changed') {
    super(409, message)
  }
}

/** The server returned a rate-limit rejection, so this request may be retried. */
export class ChatwootRateLimit extends ChatwootApiError {
  constructor(readonly retryAt: number | undefined) {
    super(429, 'Chatwoot rate limit')
  }
}

function retryAt(header: string | null) {
  if (!header) return
  const time = /^\d+$/.test(header)
    ? Date.now() + Number(header) * 1000
    : Date.parse(header)
  return Number.isSafeInteger(time) ? time : undefined
}

const STATES = new Map<string, TicketState>([
  ['open', 'open'],
  ['pending', 'waiting'],
  ['snoozed', 'waiting'],
  ['resolved', 'closed'],
])
const DESK_STATE: Record<TicketState, string> = {
  open: 'open',
  waiting: 'pending',
  closed: 'resolved',
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ChatwootApiError(502, 'invalid Chatwoot response')
  return value as Record<string, unknown>
}

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function chatwootExternalChannel(channel: string | null) {
  if (channel === 'Channel::Email') return 'email'
  if (channel === 'Channel::TwilioSms' || channel === 'Channel::Sms')
    return 'sms'
}

function textMessage(
  row: Record<string, unknown>,
  privateNote = false
): ChatwootPublicMessage | undefined {
  if (row.private !== privateNote || row.status === 'failed') return undefined
  const { id, content, content_type, created_at, message_type } = row
  const direction =
    message_type === 0 ? 'incoming' : message_type === 1 ? 'outgoing' : null
  const attributes =
    row.content_attributes == null ? undefined : object(row.content_attributes)
  if (
    attributes?.deleted === true ||
    attributes?.forwarded_message_id != null ||
    !direction ||
    !positiveId(id) ||
    !timestamp(created_at) ||
    (content_type !== 'text' && content_type !== 'incoming_email')
  )
    return undefined
  const sourceId = row.source_id
  const platformSource =
    typeof sourceId === 'string' && PLATFORM_SOURCE.test(sourceId)
  if (privateNote && (!platformSource || direction !== 'outgoing'))
    return undefined
  let text = content
  if (direction === 'incoming' && content_type === 'incoming_email') {
    const email = object(attributes?.email ?? {})
    // Chatwoot sends the trimmed plain-text reply in either MIME part.
    const plain = object(email.text_content ?? {}).quoted
    const fromHtml = object(email.html_content ?? {}).quoted
    text =
      typeof plain === 'string'
        ? plain
        : typeof fromHtml === 'string'
          ? fromHtml
          : content
  }
  if (typeof text !== 'string' || !text.trim()) return undefined
  return {
    id,
    direction,
    text,
    createdAt: created_at,
    ...(direction === 'outgoing' &&
    row.sender &&
    typeof row.sender === 'object' &&
    'type' in row.sender &&
    row.sender.type === 'user' &&
    'id' in row.sender &&
    positiveId(row.sender.id) &&
    'name' in row.sender &&
    typeof row.sender.name === 'string'
      ? { staffName: row.sender.name, staffId: row.sender.id }
      : {}),
    ...(Array.isArray(row.attachments) &&
    row.attachments.some((a) => a?.file_type === 'image')
      ? { hasImage: true }
      : {}),
    ...oneFile(row.attachments),
    ...(platformSource ? { sourceId } : {}),
  }
}

function oneFile(attachments: unknown): Pick<ChatwootPublicMessage, 'file'> {
  if (!Array.isArray(attachments) || attachments.length !== 1) return {}
  const { file_type, file_size, data_url } = object(attachments[0])
  return file_type === 'file' &&
    positiveId(file_size) &&
    typeof data_url === 'string'
    ? { file: { size: file_size, url: data_url } }
    : {}
}

// Chatwoot's Active Storage links. Each is signed and does not check who asks.
const STORED_FILE = '/rails/active_storage/'

export function createChatwootReader(config: Config, fetchImpl = fetch) {
  const origin = deskOrigin({ CHATWOOT_URL: config.origin })
  if (!origin || !config.token || !positiveId(config.accountId))
    throw new ChatwootApiError(503, 'Chatwoot bridge is not configured')
  const base = new URL(origin)
  const accountPath = `/api/v1/accounts/${config.accountId}`

  async function destinationProof(
    ref: ConversationAddress,
    conversation: ChatwootConversation
  ) {
    const channel = chatwootExternalChannel(conversation.channel)
    if (!channel || !conversation.externalAddress || !config.destinationKey)
      return
    return hmac(
      config.destinationKey,
      JSON.stringify([
        'chatwoot-external-destination-v1',
        ref.accountId,
        conversation.inboxId,
        ref.conversationId,
        conversation.contactId,
        channel,
        conversation.externalAddress,
      ])
    )
  }

  async function verifyLinkedContact(
    link: LinkedChatwootConversation,
    conversation: ChatwootConversation
  ) {
    if (conversation.contactId !== link.contactId)
      throw new ChatwootDestinationChanged('Chatwoot contact changed')
    if (link.expectedIdentifier) {
      if (
        conversation.channel !== 'Channel::Api' ||
        conversation.verifiedIdentifier !== link.expectedIdentifier
      )
        throw new ChatwootDestinationChanged(
          'Chatwoot Platform contact identity changed or is unverified'
        )
      await requirePlatformInbox(link.inboxId)
      return
    }
    const channel = chatwootExternalChannel(conversation.channel)
    if (!link.destinationProof && !channel) return
    if (!channel) throw new ChatwootDestinationChanged()
    const currentProof = await destinationProof(link, conversation)
    if (!link.destinationProof || !currentProof)
      throw new ChatwootApiError(
        409,
        'Chatwoot delivery destination is unverified'
      )
    if (currentProof !== link.destinationProof)
      throw new ChatwootDestinationChanged()
  }

  function conversationPath(ref: ConversationAddress) {
    if (
      ref.accountId !== config.accountId ||
      (ref.inboxId !== undefined && !config.inboxIds.has(ref.inboxId)) ||
      !positiveId(ref.conversationId)
    )
      throw new ChatwootApiError(400, 'invalid Chatwoot conversation reference')
    return `${accountPath}/conversations/${ref.conversationId}`
  }

  async function request(path: string, body?: object, ignoreBody = false) {
    const response = await fetchImpl(new URL(path, base), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${config.token}`,
        ...(body === undefined || body instanceof FormData
          ? {}
          : { 'Content-Type': 'application/json' }),
      },
      body:
        body instanceof FormData
          ? body
          : body === undefined
            ? undefined
            : JSON.stringify(body),
      // Workers supports manual redirects. A 3xx fails the status check below.
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    })
    if (response.status === 429)
      throw new ChatwootRateLimit(retryAt(response.headers.get('retry-after')))
    if (!response.ok)
      throw new ChatwootApiError(response.status, 'Chatwoot request failed')
    return ignoreBody
      ? ({} as Record<string, unknown>)
      : object(await response.json())
  }

  async function requirePlatformInbox(inboxId: number) {
    if (!config.inboxIds.has(inboxId))
      throw new ChatwootApiError(400, 'invalid Platform inbox')
    const inbox = await request(`${accountPath}/inboxes/${inboxId}`)
    if (
      inbox.id !== inboxId ||
      inbox.channel_type !== 'Channel::Api' ||
      inbox.hmac_mandatory !== true
    )
      throw new ChatwootDestinationChanged(
        'Platform inbox must require identity verification'
      )
    return inbox.inbox_identifier
  }

  async function findContact(identifier: string): Promise<number | undefined> {
    const query = new URLSearchParams({
      q: identifier,
      include_contact_inboxes: 'false',
    })
    const result = await request(`${accountPath}/contacts/search?${query}`)
    if (!Array.isArray(result.payload))
      throw new ChatwootApiError(502, 'invalid Chatwoot contacts response')
    const contacts = (result.payload as unknown[])
      .map(object)
      .filter((contact) => contact.identifier === identifier)
    if (contacts.length > 1 || object(result.meta ?? {}).has_more === true)
      throw new ChatwootApiError(409, 'ambiguous Chatwoot contact')
    const [match] = contacts
    if (!match) return undefined
    return verifyContact(match, identifier)
  }

  function verifyContact(contact: Record<string, unknown>, identifier: string) {
    if (
      !positiveId(contact.id) ||
      contact.identifier !== identifier ||
      contact.blocked === true ||
      (contact.account_id !== undefined &&
        contact.account_id !== config.accountId)
    )
      throw new ChatwootApiError(409, 'unexpected Chatwoot contact')
    return contact.id
  }

  function verifyConversationRequest(input: PlatformConversationRequest) {
    if (
      !config.inboxIds.has(input.inboxId) ||
      !positiveId(input.contactId) ||
      !PLATFORM_CONTACT.test(input.identifier) ||
      !PLATFORM_TICKET.test(input.reference)
    )
      throw new ChatwootApiError(400, 'invalid Platform conversation reference')
  }

  function verifyProvisionedConversation(
    row: Record<string, unknown>,
    input: PlatformConversationRequest
  ): LinkedChatwootConversation {
    const meta = object(row.meta)
    const contact = object(meta.sender)
    if (
      row.account_id !== config.accountId ||
      row.inbox_id !== input.inboxId ||
      !positiveId(row.id) ||
      contact.id !== input.contactId ||
      contact.identifier !== input.identifier ||
      meta.hmac_verified !== true ||
      meta.channel !== 'Channel::Api' ||
      object(row.additional_attributes).arcforge_ticket_ref !== input.reference
    )
      throw new ChatwootApiError(
        409,
        'Chatwoot did not confirm the Platform ticket identity'
      )
    return {
      accountId: config.accountId,
      inboxId: input.inboxId,
      conversationId: row.id,
      contactId: input.contactId,
    }
  }

  const reader = {
    publishedGuide(portal: string, locale: string, question: string) {
      return findGuide(
        request,
        base.origin,
        config.accountId,
        portal,
        locale,
        question
      )
    },
    async checkDraft(
      link: LinkedChatwootConversation,
      remote: number,
      question: string
    ) {
      if (!link.expectedIdentifier || !question.trim())
        throw new ChatwootApiError(409, 'Unverified draft')
      const current = await reader.conversation(link)
      await verifyLinkedContact(link, current)
      const path = conversationPath(link) + '/messages'
      const page = await request(path)
      const rows = Array.isArray(page.payload) ? page.payload.map(object) : []
      const latest = rows.find((row) => row.id === remote)
      if (
        current.state !== 'open' ||
        !latest ||
        rows.some((row) => !positiveId(row.id) || row.id > remote) ||
        latest.inbox_id !== link.inboxId ||
        latest.conversation_id !== link.conversationId ||
        (latest.account_id !== undefined &&
          latest.account_id !== link.accountId) ||
        textMessage(latest)?.direction !== 'incoming' ||
        latest.content !== question
      )
        throw new ChatwootApiError(409, 'Draft no longer current')
    },
    async privateDraft(
      link: LinkedChatwootConversation,
      remote: number,
      question: string,
      text: string,
      reserve: () => Promise<boolean>
    ) {
      await reader.checkDraft(link, remote, question)
      if (!text.trim() || !(await reserve()))
        throw new ChatwootApiError(409, 'Draft already claimed')
      const path = conversationPath(link) + '/messages'
      const result = await request(path, {
        message_type: 'outgoing',
        content_type: 'text',
        private: true,
        content: text,
      })
      if (
        !positiveId(result.id) ||
        result.private !== true ||
        result.message_type !== 1 ||
        result.status === 'failed' ||
        result.inbox_id !== link.inboxId ||
        result.conversation_id !== link.conversationId ||
        (result.account_id !== undefined &&
          result.account_id !== link.accountId)
      )
        throw new ChatwootApiError(502, 'Check private note receipt')
      return result.id
    },
    destinationProof,
    verifyLinkedContact,
    // Reads the message again on each call. A deleted message, or one that is
    // now private, has no file, and an old signed link is never reused.
    async platformFile(
      link: LinkedChatwootConversation,
      messageId: number,
      expected: { sourceId: string; size: number },
      storageOrigin?: string
    ): Promise<ReadableStream> {
      if (!link.expectedIdentifier || !positiveId(messageId))
        throw new ChatwootApiError(400, 'invalid Chatwoot file reference')
      await verifyLinkedContact(link, await reader.conversation(link))
      const page = await reader.messages(link, messageId + 1)
      const message = page.messages.find((row) => row.id === messageId)
      if (
        !message?.file ||
        message.sourceId !== expected.sourceId ||
        message.file.size !== expected.size
      )
        throw new ChatwootApiError(404, 'Chatwoot file not found')
      // Use only the path of the link: the desk may name its public host.
      let target = new URL(new URL(message.file.url).pathname, base)
      const headers = new AbortController()
      const timer = setTimeout(() => headers.abort(), 15_000)
      try {
        for (let hop = 0; hop < 3; hop++) {
          const stored =
            target.origin === base.origin &&
            target.pathname.startsWith(STORED_FILE)
          if (
            !stored &&
            !(hop > 0 && storageOrigin && target.origin === storageOrigin)
          )
            break
          // No API token: the link is signed, and storage may be another host.
          const response = await fetchImpl(target, {
            method: 'GET',
            // A compressed reply would not match the recorded size.
            headers: { 'Accept-Encoding': 'identity' },
            redirect: 'manual',
            signal: headers.signal,
          })
          const next = response.headers.get('location')
          if (response.status >= 300 && response.status < 400 && next) {
            await response.body?.cancel()
            target = new URL(next, target)
            continue
          }
          const length = response.headers.get('content-length')
          if (
            response.status !== 200 ||
            !response.body ||
            (length !== null && Number(length) !== expected.size)
          ) {
            await response.body?.cancel()
            break
          }
          return response.body
        }
      } finally {
        // Limits the wait for a reply, not the time a slow reader takes.
        clearTimeout(timer)
      }
      throw new ChatwootApiError(502, 'Chatwoot file is unavailable')
    },
    async conversation(
      ref: ConversationAddress
    ): Promise<ChatwootConversation> {
      const payload = await request(conversationPath(ref))
      const state =
        typeof payload.status === 'string'
          ? STATES.get(payload.status)
          : undefined
      if (
        ref.inboxId === undefined &&
        (!positiveId(payload.inbox_id) ||
          !config.inboxIds.has(payload.inbox_id))
      )
        throw new ChatwootApiError(404, 'Chatwoot inbox is outside the bridge')
      if (
        payload.id !== ref.conversationId ||
        payload.account_id !== ref.accountId ||
        !positiveId(payload.inbox_id) ||
        (ref.inboxId !== undefined && payload.inbox_id !== ref.inboxId) ||
        !state ||
        !timestamp(payload.updated_at)
      )
        throw new ChatwootApiError(502, 'unexpected Chatwoot conversation')
      const meta = object(payload.meta)
      const sender = object(meta.sender)
      if (!positiveId(sender.id))
        throw new ChatwootApiError(502, 'Chatwoot conversation has no contact')
      const channel = typeof meta.channel === 'string' ? meta.channel : null
      const externalChannel = chatwootExternalChannel(channel)
      let externalAddress = externalChannel === 'email' ? sender.email : null
      if (externalChannel === 'sms') {
        const lastMessage = Array.isArray(payload.messages)
          ? payload.messages[0]
          : undefined
        const message = object(
          payload.last_non_activity_message ?? lastMessage ?? {}
        )
        const conversation = object(message.conversation ?? {})
        externalAddress = object(conversation.contact_inbox ?? {}).source_id
      }
      const emailSubject =
        meta.channel === 'Channel::Email'
          ? object(payload.additional_attributes ?? {}).mail_subject
          : undefined
      const subject =
        typeof emailSubject === 'string'
          ? emailSubject.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX).trim()
          : ''
      const customTitle = object(
        payload.custom_attributes ?? {}
      ).arcforge_ticket_title
      return {
        ...(typeof customTitle === 'string'
          ? { platformTitle: customTitle }
          : {}),
        inboxId: payload.inbox_id,
        state,
        updatedAt: payload.updated_at,
        ...(timestamp(payload.contact_last_seen_at)
          ? { contactLastSeen: payload.contact_last_seen_at }
          : {}),
        lastMessageAt: timestamp(payload.last_message_at)
          ? payload.last_message_at
          : null,
        contactId: sender.id,
        channel,
        ...(typeof externalAddress === 'string' && externalAddress.trim()
          ? { externalAddress: externalAddress.trim().toLowerCase() }
          : {}),
        ...(subject ? { emailSubject: subject } : {}),
        verifiedIdentifier:
          meta.hmac_verified === true &&
          typeof sender.identifier === 'string' &&
          sender.identifier.length > 0
            ? sender.identifier
            : null,
      }
    },

    async messages(
      ref: ChatwootSyncHint,
      before?: number,
      privateReceipts = false,
      emailAudience?: EmailAudience
    ): Promise<ChatwootMessagePage> {
      if (before !== undefined && !positiveId(before))
        throw new ChatwootApiError(400, 'invalid Chatwoot message cursor')
      const query = before === undefined ? '' : `?before=${before}`
      const page = await request(`${conversationPath(ref)}/messages${query}`)
      if (!Array.isArray(page.payload))
        throw new ChatwootApiError(502, 'invalid Chatwoot message page')
      const messages: ChatwootPublicMessage[] = []
      const forwardedMessageIds: number[] = []
      let unsafeClaimReply = false
      let cursor: number | null = null
      for (const value of page.payload as unknown[]) {
        const row = object(value)
        if (
          !positiveId(row.id) ||
          (before !== undefined && row.id >= before) ||
          row.inbox_id !== ref.inboxId ||
          row.conversation_id !== ref.conversationId ||
          (row.account_id !== undefined && row.account_id !== ref.accountId)
        )
          throw new ChatwootApiError(502, 'unexpected Chatwoot message')
        cursor = cursor === null ? row.id : Math.min(cursor, row.id)
        const message = textMessage(row, privateReceipts)
        if (emailAudience?.linkCode) {
          if (row.message_type !== 1 || row.private !== false) continue
          const attributes = object(row.content_attributes ?? {})
          const forwarded = attributes.forwarded_message_id
          if (positiveId(forwarded)) forwardedMessageIds.push(forwarded)
          const subject = object(attributes.email ?? {}).subject
          const inBody =
            typeof row.content === 'string' &&
            row.content.toLowerCase().includes(emailAudience.linkCode)
          const inSubject =
            typeof subject === 'string' &&
            subject.toLowerCase().includes(emailAudience.linkCode)
          if (!inBody && !inSubject) continue
          if (!message || !matchesEmailAudience(row, message, emailAudience))
            unsafeClaimReply = true
          else if (inBody) messages.push(message)
          continue
        }
        if (
          message &&
          (!emailAudience || matchesEmailAudience(row, message, emailAudience))
        )
          messages.push(message)
      }
      messages.sort((a, b) => a.id - b.id)
      return {
        messages,
        before: cursor,
        ...(unsafeClaimReply ? { unsafeClaimReply } : {}),
        ...(forwardedMessageIds.length ? { forwardedMessageIds } : {}),
      }
    },
  }

  return {
    ...reader,
    async hasEmailClaimReply(
      link: LinkedChatwootConversation,
      address: string,
      code: string
    ) {
      const current = await reader.conversation(link)
      await verifyLinkedContact(link, current)
      let before: number | undefined
      const codeMessageIds = new Set<number>()
      const forwardedIds = new Set<number>()
      while (true) {
        const page = await reader.messages(link, before, false, {
          address,
          linkCode: code,
        })
        if (page.unsafeClaimReply) return false
        for (const message of page.messages) codeMessageIds.add(message.id)
        for (const id of page.forwardedMessageIds ?? []) forwardedIds.add(id)
        if (page.before === null) break
        before = page.before
      }
      if (
        !codeMessageIds.size ||
        [...codeMessageIds].some((id) => forwardedIds.has(id))
      )
        return false
      const latest = await reader.conversation(link)
      await verifyLinkedContact(link, latest)
      return (
        latest.updatedAt === current.updatedAt &&
        latest.lastMessageAt === current.lastMessageAt
      )
    },
    requirePlatformInbox,
    async getPlatformContact(
      identifier: string,
      name: string
    ): Promise<number> {
      if (!PLATFORM_CONTACT.test(identifier))
        throw new ChatwootApiError(400, 'invalid Platform contact identifier')
      const existing = await findContact(identifier)
      if (existing !== undefined) return existing
      try {
        const created = await request(`${accountPath}/contacts`, {
          identifier,
          name,
        })
        return verifyContact(
          object(object(created.payload).contact),
          identifier
        )
      } catch (error) {
        // The identifier is unique per Chatwoot account. Re-read if another
        // request created it concurrently or a response was lost.
        const found = await findContact(identifier)
        if (found !== undefined) return found
        throw error
      }
    },
    async createPlatformConversation(
      input: PlatformConversationRequest,
      identityKey: string,
      title: string,
      state: TicketState,
      beforeSend: () => Promise<boolean>
    ): Promise<LinkedChatwootConversation | undefined> {
      verifyConversationRequest(input)
      const identifierHash = await hmac(identityKey, input.identifier)
      if (!(await beforeSend())) return
      const conversation = await request(`${accountPath}/conversations`, {
        inbox_id: input.inboxId,
        contact_id: input.contactId,
        identifier: input.identifier,
        identifier_hash: identifierHash,
        source_id: input.reference,
        additional_attributes: {
          arcforge_ticket_ref: input.reference,
          arcforge_ticket_title: title,
          ...(input.agent && {
            arcforge_agent_id: input.agent.id,
            arcforge_agent_name: input.agent.name,
          }),
        },
        status: DESK_STATE[state],
      })
      return verifyProvisionedConversation(conversation, input)
    },
    async findPlatformConversation(input: PlatformConversationRequest) {
      verifyConversationRequest(input)
      // Contact history is capped at 25 conversations. Ask for the exact
      // contact-inbox source ID used on create, including resolved tickets.
      const query = new URLSearchParams({
        inbox_id: String(input.inboxId),
        source_id: input.reference,
        status: 'all',
        assignee_type: 'all',
      })
      const response = await request(`${accountPath}/conversations?${query}`)
      const result = object(response.data)
      if (!Array.isArray(result.payload))
        throw new ChatwootApiError(
          502,
          'invalid Chatwoot contact conversations response'
        )
      const total = object(result.meta).all_count
      if (
        typeof total !== 'number' ||
        !Number.isSafeInteger(total) ||
        total < 0
      )
        throw new ChatwootApiError(502, 'invalid Chatwoot conversation count')
      if (total > 1 || result.payload.length > 1)
        throw new ChatwootApiError(409, 'ambiguous Chatwoot conversation')
      if (total !== result.payload.length)
        throw new ChatwootApiError(409, 'Chatwoot conversation lookup changed')
      if (total === 1)
        return verifyProvisionedConversation(object(result.payload[0]), input)
    },
    // The account endpoint updates an agent's last-seen. Customer receipts
    // use the API inbox's contact endpoint and its own signed identity.
    async markContactSeen(
      link: LinkedChatwootConversation,
      identityKey: string,
      messageId: number
    ) {
      const identifier = link.expectedIdentifier
      if (!identifier || !PLATFORM_CONTACT.test(identifier))
        throw new ChatwootDestinationChanged()
      const inbox = await requirePlatformInbox(link.inboxId)
      const row = await request(conversationPath(link))
      const meta = object(row.meta),
        sender = object(meta.sender)
      const last = object(row.last_non_activity_message ?? {})
      const source = object(
        object(last.conversation ?? {}).contact_inbox ?? {}
      ).source_id
      if (
        row.id !== link.conversationId ||
        row.account_id !== link.accountId ||
        row.inbox_id !== link.inboxId ||
        sender.id !== link.contactId ||
        sender.identifier !== identifier ||
        meta.hmac_verified !== true ||
        meta.channel !== 'Channel::Api' ||
        typeof inbox !== 'string' ||
        !/^[a-zA-Z0-9_-]+$/.test(inbox) ||
        typeof source !== 'string' ||
        !/^[a-zA-Z0-9_:-]+$/.test(source)
      )
        throw new ChatwootDestinationChanged()
      if (last.id !== messageId)
        throw new ChatwootApiError(409, 'Conversation changed')
      const path =
        '/public/api/v1/inboxes/' +
        inbox +
        '/contacts/' +
        encodeURIComponent(source) +
        '/conversations/' +
        link.conversationId +
        '/update_last_seen'
      const response = await fetchImpl(new URL(path, base), {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier_hash: await hmac(identityKey, identifier),
        }),
        signal: AbortSignal.timeout(10000),
      })
      if (!response.ok)
        throw new ChatwootApiError(
          response.status,
          'Unable to mark conversation read'
        )
    },
    async provisionedReference(ref: ChatwootSyncHint) {
      const row = await request(conversationPath(ref))
      const reference = object(
        row.additional_attributes ?? {}
      ).arcforge_ticket_ref
      if (typeof reference !== 'string' || !PLATFORM_TICKET.test(reference))
        return
      const contact = object(object(row.meta).sender)
      if (!positiveId(contact.id) || typeof contact.identifier !== 'string')
        return
      const input = {
        inboxId: ref.inboxId,
        contactId: contact.id,
        identifier: contact.identifier,
        reference,
      }
      verifyConversationRequest(input)
      const verified = verifyProvisionedConversation(row, input)
      if (verified.conversationId !== ref.conversationId)
        throw new ChatwootApiError(
          409,
          'Chatwoot conversation reference changed'
        )
      return { ...verified, reference, identifier: contact.identifier }
    },
    // Only for a verified Platform API inbox with server-side merge support.
    // Creation attributes remain the original receipt. Never copy other fields back.
    async syncPlatformTitle(
      link: LinkedChatwootConversation,
      title: string,
      beforeSend: () => Promise<boolean>
    ) {
      if (!link.expectedIdentifier || !title.trim() || title.length > TITLE_MAX)
        throw new ChatwootApiError(400, 'Invalid Platform metadata')
      const current = await reader.conversation(link)
      await verifyLinkedContact(link, current)
      if (current.platformTitle === title || !(await beforeSend())) return
      await request(
        conversationPath(link) + '/custom_attributes',
        { merge: true, custom_attributes: { arcforge_ticket_title: title } },
        true
      )
      const confirmed = await reader.conversation(link)
      await verifyLinkedContact(link, confirmed)
      if (confirmed.platformTitle !== title)
        throw new ChatwootApiError(502, 'Chatwoot title not confirmed')
    },
    async setPlatformStatus(
      link: LinkedChatwootConversation,
      state: TicketState,
      beforeSend: () => Promise<boolean>
    ): Promise<ChatwootConversation | undefined> {
      const current = await reader.conversation(link)
      await verifyLinkedContact(link, current)
      if (current.state === state) return current
      if (!(await beforeSend())) return
      await request(`${conversationPath(link)}/toggle_status`, {
        status: DESK_STATE[state],
      })
      const confirmed = await reader.conversation(link)
      await verifyLinkedContact(link, confirmed)
      if (confirmed.state !== state)
        throw new ChatwootApiError(409, 'Chatwoot status was not confirmed')
      return confirmed
    },
    async sendPlatformMessage(
      link: LinkedChatwootConversation,
      message: ChatwootPlatformMessage,
      beforeSend?: () => Promise<boolean>
    ): Promise<number> {
      if (!PLATFORM_SOURCE.test(message.sourceId) || !message.text.trim())
        throw new ChatwootApiError(400, 'invalid Platform support message')
      const conversation = await reader.conversation(link)
      await verifyLinkedContact(link, conversation)
      const privateNote = message.noteChannel !== undefined
      if (
        privateNote
          ? message.direction !== 'outgoing' ||
            chatwootExternalChannel(conversation.channel) !==
              message.noteChannel
          : conversation.channel !== 'Channel::Api'
      )
        throw new ChatwootApiError(
          409,
          'Platform message does not match the connected inbox'
        )
      if (beforeSend && !(await beforeSend()))
        throw new ChatwootApiError(409, 'Platform message is already claimed')
      const fields = {
        content: message.text,
        content_type: 'text',
        message_type: message.direction,
        private: privateNote,
        source_id: message.sourceId,
      }
      let payload: object = fields
      if (message.image || message.file) {
        const form = new FormData()
        for (const [key, value] of Object.entries(fields))
          form.set(key, String(value))
        if (message.image) {
          const file = decodeImage(message.image)
          form.append('attachments[]', file, 'image.' + file.type.slice(6))
        } else if (message.file)
          form.append('attachments[]', message.file.data, message.file.name)
        payload = form
      }
      const result = await request(
        conversationPath(link) + '/messages',
        payload
      )
      const posted = textMessage(result, privateNote)
      if (
        result.inbox_id !== link.inboxId ||
        result.conversation_id !== link.conversationId ||
        (result.account_id !== undefined &&
          result.account_id !== link.accountId) ||
        posted?.sourceId !== message.sourceId ||
        (message.image && !posted?.hasImage) ||
        (message.file && posted?.file?.size !== message.file.data.size) ||
        posted?.direction !== message.direction
      )
        throw new ChatwootApiError(502, 'unexpected Chatwoot message receipt')
      return posted.id
    },
  }
}

export function findPlatformMessage(
  snapshot: Pick<
    Awaited<ReturnType<typeof readLinkedChatwootConversation>>,
    'messages'
  >,
  message: ChatwootPlatformMessage
): number | undefined {
  const matchingSource = snapshot.messages.filter(
    (row) => row.sourceId === message.sourceId
  )
  if (matchingSource.length === 0) return undefined
  const [existing] = matchingSource
  if (
    matchingSource.length !== 1 ||
    !existing ||
    existing.direction !== message.direction ||
    (message.image && !existing.hasImage) ||
    (message.file && existing.file?.size !== message.file.data.size) ||
    existing.text !== message.text
  )
    throw new ChatwootApiError(409, 'ambiguous Chatwoot message receipt')
  return existing.id
}

/** Read a conversation only after it is linked to an authenticated contact. */
export async function readLinkedChatwootConversation(
  reader: ReturnType<typeof createChatwootReader>,
  link: LinkedChatwootConversation
) {
  return readConversationMessages(reader, link, false)
}

export async function recoverPlatformMessage(
  reader: ReturnType<typeof createChatwootReader>,
  link: LinkedChatwootConversation,
  message: ChatwootPlatformMessage
) {
  const snapshot = await readConversationMessages(
    reader,
    link,
    message.noteChannel !== undefined
  )
  if (
    message.noteChannel &&
    chatwootExternalChannel(snapshot.channel) !== message.noteChannel
  )
    throw new ChatwootApiError(409, 'Chatwoot channel changed')
  return findPlatformMessage(snapshot, message)
}

async function readConversationMessages(
  reader: ReturnType<typeof createChatwootReader>,
  link: LinkedChatwootConversation,
  privateReceipts: boolean
): Promise<ChatwootConversation & { messages: ChatwootPublicMessage[] }> {
  const current = await reader.conversation(link)
  await reader.verifyLinkedContact(link, current)

  const messages = new Map<number, ChatwootPublicMessage>()
  const emailAudience =
    !privateReceipts &&
    current.channel === 'Channel::Email' &&
    current.externalAddress
      ? { address: current.externalAddress }
      : undefined
  let before: number | undefined
  while (true) {
    const page = await reader.messages(
      link,
      before,
      privateReceipts,
      emailAudience
    )
    for (const message of page.messages) messages.set(message.id, message)
    if (page.before === null) {
      // Reject a mixed snapshot if the desk changes while we read its pages.
      const latest = await reader.conversation(link)
      await reader.verifyLinkedContact(link, latest)
      if (
        latest.updatedAt !== current.updatedAt ||
        latest.lastMessageAt !== current.lastMessageAt ||
        latest.state !== current.state ||
        latest.contactId !== current.contactId ||
        latest.channel !== current.channel ||
        latest.externalAddress !== current.externalAddress ||
        latest.verifiedIdentifier !== current.verifiedIdentifier
      )
        throw new ChatwootApiError(
          409,
          'Chatwoot conversation changed during reconciliation'
        )
      return {
        ...latest,
        messages: [...messages.values()].sort((a, b) => a.id - b.id),
      }
    }
    before = page.before
  }
}
