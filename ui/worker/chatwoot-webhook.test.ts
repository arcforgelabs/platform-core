import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { receiveChatwootWebhook } from './chatwoot-webhook'

const now = 1797089000
const config = {
  secret: 'local-fixture-signing-secret',
  accountId: 42,
  inboxIds: new Set([7, 8]),
}

function signedRequest(body: string, timestamp = now, received = body) {
  const signature = createHmac('sha256', config.secret)
    .update(`${timestamp}.${body}`)
    .digest('hex')
  return new Request('https://platform.example/webhooks/chatwoot', {
    method: 'POST',
    body: received,
    headers: {
      'X-Chatwoot-Timestamp': String(timestamp),
      'X-Chatwoot-Signature': `sha256=${signature}`,
    },
  })
}

const emailReply = {
  event: 'message_created',
  id: 35,
  private: false,
  message_type: 'outgoing',
  content: 'The reply was sent.',
  account: { id: 42 },
  inbox: { id: 7 },
  conversation: { id: 113, account_id: 42, inbox_id: 7 },
}

describe('Chatwoot webhook admission', () => {
  it('checks the raw signature and returns only a conversation hint', async () => {
    const raw = JSON.stringify(
      { ...emailReply, content: 'Thanks, Sam 👋' },
      null,
      2
    )
    await expect(
      receiveChatwootWebhook(signedRequest(raw), config, now)
    ).resolves.toEqual({
      accountId: 42,
      inboxId: 7,
      conversationId: 113,
      receipt: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    await expect(
      receiveChatwootWebhook(signedRequest(raw, now, raw + ' '), config, now)
    ).rejects.toMatchObject({ status: 401 })
  })

  it('skips notes, ambiguous visibility and events outside the configured desk', async () => {
    const scenarios = [
      { ...emailReply, private: true },
      { ...emailReply, private: undefined },
      { ...emailReply, account: { id: 43 } },
      { ...emailReply, inbox: { id: 8 } },
      {
        ...emailReply,
        inbox: { id: 9 },
        conversation: { id: 113, inbox_id: 9 },
      },
      { ...emailReply, event: 'conversation_typing_on' },
    ]
    for (const event of scenarios) {
      await expect(
        receiveChatwootWebhook(
          signedRequest(JSON.stringify(event)),
          config,
          now
        )
      ).resolves.toBeNull()
    }
  })

  it('uses the same hint for different deliveries and delayed status signals', async () => {
    const hint = { accountId: 42, inboxId: 7, conversationId: 113 }
    for (const status of ['resolved', 'open', 'pending']) {
      const payload = {
        event: 'conversation_status_changed',
        id: 113,
        account_id: 42,
        inbox_id: 7,
        status,
      }
      await expect(
        receiveChatwootWebhook(
          signedRequest(JSON.stringify(payload), now - 120),
          config,
          now
        )
      ).resolves.toMatchObject(hint)
    }
  })

  it('rejects stale, future-dated and oversized bodies', async () => {
    const raw = JSON.stringify(emailReply)
    for (const timestamp of [now - 301, now + 301]) {
      await expect(
        receiveChatwootWebhook(signedRequest(raw, timestamp), config, now)
      ).rejects.toMatchObject({ status: 401 })
    }
    await expect(
      receiveChatwootWebhook(
        signedRequest('x'.repeat(256 * 1024 + 1)),
        config,
        now
      )
    ).rejects.toMatchObject({ status: 413 })
  })
})
