const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// What the support desk sends about the open ticket (a Chatwoot dashboard
// app). Only the contact's identifier is used, and only when the ticket's
// own contact inbox passed the hash the console made
// (conversation.meta.hmac_verified, worker/support-desk.ts). A contact can
// carry an identifier on an unverified ticket: an outsider's anonymous
// contact that Chatwoot merged by email. Name, email and custom attributes
// come from the customer's browser, so they decide nothing.
export function identifierFrom(
  origin: string,
  event: MessageEvent
): string | null | undefined {
  return deskContextFrom(origin, event)?.uid
}

export function deskContextFrom(origin: string, event: MessageEvent) {
  if (event.origin !== origin || typeof event.data !== 'string')
    return undefined
  try {
    const m = JSON.parse(event.data) as {
      event?: string
      data?: {
        contact?: { identifier?: unknown }
        conversation?: {
          id?: unknown
          inbox_id?: unknown
          meta?: { hmac_verified?: unknown; channel?: unknown }
        }
      }
    }
    if (m.event !== 'appContext') return undefined
    const conversation = m.data?.conversation
    const id = m.data?.contact?.identifier
    const uid =
      conversation?.meta?.hmac_verified === true &&
      typeof id === 'string' &&
      UID.test(id)
        ? id
        : null
    const inboxId = conversation?.inbox_id
    const conversationId = conversation?.id
    const channel = conversation?.meta?.channel
    const external =
      (channel === 'Channel::Email' ||
        channel === 'Channel::TwilioSms' ||
        channel === 'Channel::Sms') &&
      validId(inboxId) &&
      validId(conversationId)
        ? { inboxId, conversationId }
        : undefined
    return { uid, external }
  } catch {
    return undefined
  }
}

function validId(id: unknown): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0
}

export function deskConversationFromUrl(value: string, origin: string) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return
  }
  if (url.origin !== origin || url.username || url.password) return
  const match =
    /^\/app\/accounts\/([1-9]\d*)(?:\/inbox\/[1-9]\d*)?\/conversations\/([1-9]\d*)\/?$/.exec(
      url.pathname
    )
  if (!match) return
  const accountId = Number(match[1])
  const conversationId = Number(match[2])
  if (validId(accountId) && validId(conversationId))
    return { accountId, conversationId }
}
