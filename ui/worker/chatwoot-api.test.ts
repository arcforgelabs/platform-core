import { describe, expect, it, vi } from 'vitest'
import {
  createChatwootReader,
  findPlatformMessage,
  readLinkedChatwootConversation,
} from './chatwoot-api'

const config = {
  origin: 'https://chatwoot.example',
  token: 'fixture-token',
  accountId: 42,
  inboxIds: new Set([7, 8]),
}
const ref = { accountId: 42, inboxId: 7, conversationId: 113 }

const conversation = {
  id: 113,
  account_id: 42,
  inbox_id: 7,
  status: 'pending',
  updated_at: 1797089000.125,
  last_message_at: 1797089000,
  meta: {
    hmac_verified: true,
    channel: 'Channel::Api',
    sender: {
      id: 34,
      identifier: 'signed-platform-id',
      email: 'fixture@example.test',
    },
  },
}

function message(id: number, attributes: Record<string, unknown> = {}) {
  return {
    id,
    inbox_id: 7,
    conversation_id: 113,
    private: false,
    message_type: 1,
    content_type: 'text',
    content: 'Customer-visible support reply',
    created_at: 1797089000,
    ...attributes,
  }
}

describe('Chatwoot conversation reader', () => {
  it.each(['contact', 'inbox', 'message', 'verification'])(
    'does not send last seen after a change in %s',
    async (field) => {
      const identifier = 'arcforge-' + 'a'.repeat(64)
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            id: 7,
            channel_type: 'Channel::Api',
            hmac_mandatory: true,
            inbox_identifier: 'api',
          })
        )
        .mockResolvedValueOnce(
          Response.json({
            ...conversation,
            inbox_id: field === 'inbox' ? 8 : 7,
            meta: {
              ...conversation.meta,
              hmac_verified: field !== 'verification',
              sender: { identifier, id: field === 'contact' ? 35 : 34 },
            },
            last_non_activity_message: {
              id: field === 'message' ? 99 : 98,
              conversation: { contact_inbox: { source_id: 'contact' } },
            },
          })
        )
      await expect(
        createChatwootReader(config, fetcher).markContactSeen(
          { ...ref, contactId: 34, expectedIdentifier: identifier },
          'key',
          98
        )
      ).rejects.toThrow()
      expect(fetcher).toHaveBeenCalledTimes(2)
    }
  )

  it('gets current status and the inbox-verified identifier without customer contact details', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(conversation))
    const reader = createChatwootReader(config, fetcher)
    await expect(reader.conversation(ref)).resolves.toEqual({
      inboxId: ref.inboxId,
      state: 'waiting',
      updatedAt: 1797089000.125,
      lastMessageAt: 1797089000,
      contactId: 34,
      channel: 'Channel::Api',
      verifiedIdentifier: 'signed-platform-id',
    })
    const options = fetcher.mock.calls[0]?.[1]
    expect(fetcher.mock.calls[0]?.[0]?.toString()).toBe(
      'https://chatwoot.example/api/v1/accounts/42/conversations/113'
    )
    expect(new Headers(options?.headers).get('Authorization')).toBe(
      'Bearer fixture-token'
    )
    expect(options?.redirect).toBe('manual')
  })

  it('rejects a redirect without following it', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.redirect('https://elsewhere.example', 307))
    const reader = createChatwootReader(config, fetcher)
    await expect(reader.conversation(ref)).rejects.toMatchObject({
      status: 307,
    })
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      new URL('https://chatwoot.example/api/v1/accounts/42/conversations/113'),
      expect.objectContaining({ redirect: 'manual' })
    )
  })

  it('returns no identity assertion for an unverified or missing HMAC flag', async () => {
    for (const hmac_verified of [false, undefined, 'true']) {
      const fixture = {
        ...conversation,
        meta: { ...conversation.meta, hmac_verified },
      }
      const reader = createChatwootReader(config, async () =>
        Response.json(fixture)
      )
      expect((await reader.conversation(ref)).verifiedIdentifier).toBeNull()
    }
  })

  it('keeps the older-page cursor moving even if the entire page is private', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        Response.json({
          payload: [
            message(31, { private: true, content: 'Sensitive staff note' }),
            message(32, { message_type: 2 }),
            message(33, { private: undefined }),
            message(34, { content_attributes: { deleted: true } }),
            message(35, { status: 'failed' }),
            message(36, {
              private: false,
              content: 'A staff forward to a third party',
              content_attributes: {
                forwarded_message_id: 28,
                to_emails: ['partner@example.test'],
              },
            }),
          ],
        })
      )
      .mockImplementationOnce(async () =>
        Response.json({
          payload: [
            message(28, {
              message_type: 0,
              content_type: 'incoming_email',
              content: 'Customer email',
            }),
            message(27),
          ],
        })
      )
      .mockImplementationOnce(async () => Response.json({ payload: [] }))
    const reader = createChatwootReader(config, fetcher)
    await expect(reader.messages(ref)).resolves.toEqual({
      messages: [],
      before: 31,
    })
    await expect(reader.messages(ref, 31)).resolves.toEqual({
      before: 27,
      messages: [
        {
          id: 27,
          direction: 'outgoing',
          text: 'Customer-visible support reply',
          createdAt: 1797089000,
        },
        {
          id: 28,
          direction: 'incoming',
          text: 'Customer email',
          createdAt: 1797089000,
        },
      ],
    })
    await expect(reader.messages(ref, 27)).resolves.toEqual({
      messages: [],
      before: null,
    })
    expect(fetcher.mock.calls[1]?.[0]?.toString()).toBe(
      'https://chatwoot.example/api/v1/accounts/42/conversations/113/messages?before=31'
    )
  })

  it('rejects cross-account and cross-inbox data and a nonadvancing cursor', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        Response.json({ ...conversation, account_id: 83 })
      )
      .mockImplementationOnce(async () =>
        Response.json({ payload: [message(29, { inbox_id: 8 })] })
      )
      .mockImplementationOnce(async () =>
        Response.json({ payload: [message(31)] })
      )
    const reader = createChatwootReader(config, fetcher)
    await expect(
      reader.conversation({ ...ref, accountId: 83 })
    ).rejects.toMatchObject({ status: 400 })
    expect(fetcher).not.toHaveBeenCalled()
    await expect(reader.conversation(ref)).rejects.toMatchObject({
      status: 502,
    })
    await expect(reader.messages(ref)).rejects.toMatchObject({ status: 502 })
    await expect(reader.messages(ref, 31)).rejects.toMatchObject({
      status: 502,
    })
  })
})

describe('send and reconcile a Platform reply', () => {
  const link = { ...ref, contactId: 34 }
  const draft = {
    sourceId: 'arcforge-message:2350a100-12f9-4312-b761-cfaaf5668035',
    direction: 'incoming' as const,
    text: 'Hello from the Platform console.',
  }
  const posted = message(78, {
    message_type: 0,
    source_id: draft.sourceId,
    content: draft.text,
  })

  it('posts to the linked API conversation with a persisted correlation marker', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => Response.json(conversation))
      .mockImplementationOnce(async () => Response.json(posted))
    await expect(
      createChatwootReader(config, fetcher).sendPlatformMessage(link, draft)
    ).resolves.toBe(78)
    const post = fetcher.mock.calls[1]?.[1]
    expect(post?.method).toBe('POST')
    expect(JSON.parse(String(post?.body))).toEqual({
      content: draft.text,
      content_type: 'text',
      message_type: 'incoming',
      private: false,
      source_id: draft.sourceId,
    })
  })

  it('does not write after the contact changes or the conversation belongs to a carrier inbox', async () => {
    for (const meta of [
      { ...conversation.meta, sender: { id: 35 } },
      { ...conversation.meta, channel: 'Channel::Sms' },
    ]) {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockImplementation(async () =>
          Response.json({ ...conversation, meta })
        )
      await expect(
        createChatwootReader(config, fetcher).sendPlatformMessage(link, draft)
      ).rejects.toMatchObject({ status: 409 })
      expect(fetcher.mock.calls.map(([, request]) => request?.method)).toEqual([
        'GET',
      ])
    }
  })

  it('recognizes an accepted reply when the original response was lost', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => Response.json(conversation))
      .mockImplementationOnce(async () => {
        throw new Error('Connection ended after send')
      })
      .mockImplementationOnce(async () => Response.json(conversation))
      .mockImplementationOnce(async () => Response.json({ payload: [posted] }))
      .mockImplementationOnce(async () => Response.json({ payload: [] }))
      .mockImplementationOnce(async () => Response.json(conversation))
    const reader = createChatwootReader(config, fetcher)
    await expect(reader.sendPlatformMessage(link, draft)).rejects.toThrow(
      'Connection ended'
    )
    const snapshot = await readLinkedChatwootConversation(reader, link)
    expect(findPlatformMessage(snapshot, draft)).toBe(78)
    expect(
      fetcher.mock.calls.filter(([, request]) => request?.method === 'POST')
    ).toHaveLength(1)
  })

  it('rejects correlation collisions and gives no receipt for a missing reply', () => {
    expect(findPlatformMessage({ messages: [] }, draft)).toBeUndefined()
    const row = {
      id: 78,
      direction: draft.direction,
      text: draft.text,
      createdAt: 1797089000,
      sourceId: draft.sourceId,
    }
    expect(() =>
      findPlatformMessage({ messages: [row, { ...row, id: 79 }] }, draft)
    ).toThrow('ambiguous Chatwoot message receipt')
  })
})

describe('read a linked conversation', () => {
  const link = { ...ref, contactId: 34 }

  it('reads public messages in order using the current Chatwoot status', async () => {
    const closed = { ...conversation, status: 'resolved' }
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => Response.json(closed))
      .mockImplementationOnce(async () =>
        Response.json({
          payload: [
            message(50, { private: true, content: 'Internal staff note' }),
            message(51, { content: 'The request is closed.' }),
          ],
        })
      )
      .mockImplementationOnce(async () =>
        Response.json({
          payload: [
            message(48, {
              message_type: 0,
              content: 'An earlier customer reply',
            }),
          ],
        })
      )
      .mockImplementationOnce(async () => Response.json({ payload: [] }))
      .mockImplementationOnce(async () => Response.json(closed))
    const actual = await readLinkedChatwootConversation(
      createChatwootReader(config, fetcher),
      link
    )
    expect(actual.state).toBe('closed')
    expect(actual.messages.map(({ text }) => text)).toEqual([
      'An earlier customer reply',
      'The request is closed.',
    ])
  })

  it('stops before requesting messages when the stored contact no longer matches', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json(conversation))
    await expect(
      readLinkedChatwootConversation(createChatwootReader(config, fetcher), {
        ...link,
        contactId: 35,
      })
    ).rejects.toMatchObject({ status: 409 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('asks the caller to reconcile again after a concurrent reopen', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        Response.json({ ...conversation, status: 'resolved' })
      )
      .mockImplementationOnce(async () => Response.json({ payload: [] }))
      .mockImplementationOnce(async () =>
        Response.json({
          ...conversation,
          status: 'open',
          updated_at: conversation.updated_at + 0.01,
        })
      )
    await expect(
      readLinkedChatwootConversation(
        createChatwootReader(config, fetcher),
        link
      )
    ).rejects.toMatchObject({ status: 409 })
  })
})
