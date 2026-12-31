import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createChatwootReader } from './chatwoot-api'
import {
  CHATWOOT_REVIEW_DELAY,
  enqueueChatwootConversation,
} from './chatwoot-inbound'
import { processChatwootProvision } from './chatwoot-provision'
import { listChatwootRecovery, provisionStatus } from './chatwoot-recovery'
import { processChatwootInbound } from './chatwoot-sync'
import type { ConsoleDb } from './db'
import { migratedD1 } from './pg/d1-migrated'
import { createTicket, setState } from './support-tickets'

const key = 'fixture-identity-key'
const provision = { inboxId: 7, identityKey: key }
let fixture: Awaited<ReturnType<typeof migratedD1>>
let db: ConsoleDb

beforeAll(async () => {
  fixture = await migratedD1('chatwoot-provision')
  db = fixture.d1
}, 60_000)
afterAll(async () => {
  await fixture?.dispose()
})
beforeEach(async () => {
  for (const table of [
    'support_chatwoot_inbound',
    'support_chatwoot_links',
    'support_chatwoot_provision',
    'support_messages',
    'support_tickets',
  ])
    await db.prepare(`DELETE FROM ${table}`).run()
})

function openTicket(account: string, now: number) {
  return createTicket(
    db,
    {
      account,
      box: null,
      originBox: null,
      title: 'Support request',
      body: 'Please check this request.',
      by: 'same-person',
      name: 'Fixture customer',
      kind: 'customer',
      provisionInChatwoot: true,
    },
    now
  )
}

type Contact = { id: number; identifier: string; name: string }
type Conversation = {
  id: number
  inbox_id: number
  account_id: number
  additional_attributes: Record<string, unknown>
  meta: { sender: Contact; channel: string; hmac_verified: boolean }
}

function fakeDesk(
  options: {
    loseResponse?: boolean
    loseBeforeCreate?: boolean
    rateLimit?: boolean
    verify?: boolean
  } = {}
) {
  let receive = Boolean(options.loseResponse)
  let loseBeforeCreate = Boolean(options.loseBeforeCreate)
  let reject = Boolean(options.rateLimit)
  const contacts: Contact[] = []
  const conversations: Conversation[] = []
  const base = '/api/v1/accounts/42'
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async (input, init) => {
      const url = new URL(input.toString())
      switch (url.pathname) {
        case `${base}/inboxes/7`:
          return Response.json({
            id: 7,
            channel_type: 'Channel::Api',
            hmac_mandatory: options.verify ?? true,
          })
        case `${base}/contacts/search`:
          return Response.json({
            payload: contacts.filter(
              (c) => c.identifier === url.searchParams.get('q')
            ),
            meta: { has_more: false },
          })
        case `${base}/contacts`: {
          const body = JSON.parse(String(init?.body))
          expect(Object.keys(body).sort()).toEqual(['identifier', 'name'])
          const contact = { id: contacts.length + 500, ...body }
          contacts.push(contact)
          return Response.json({ payload: { contact } })
        }
        case `${base}/conversations`: {
          if (init?.method === 'GET') {
            expect(url.searchParams.get('status')).toBe('all')
            expect(url.searchParams.get('assignee_type')).toBe('all')
            const matches = conversations.filter(
              (row) =>
                row.inbox_id === Number(url.searchParams.get('inbox_id')) &&
                row.additional_attributes.arcforge_ticket_ref ===
                  url.searchParams.get('source_id')
            )
            return Response.json({
              data: { payload: matches, meta: { all_count: matches.length } },
            })
          }
          if (loseBeforeCreate) {
            loseBeforeCreate = false
            throw new Error(
              'Connection stopped before Chatwoot created the conversation'
            )
          }
          if (reject) {
            reject = false
            return new Response(null, { status: 429 })
          }
          const body = JSON.parse(String(init?.body))
          const contact = contacts.find((c) => c.id === body.contact_id)!
          expect(body.identifier).toBe(contact.identifier)
          expect(body.identifier_hash).toBe(
            createHmac('sha256', key).update(contact.identifier).digest('hex')
          )
          expect(body.source_id).toBe(
            body.additional_attributes.arcforge_ticket_ref
          )
          const conversation = {
            id: conversations.length + 100,
            inbox_id: body.inbox_id,
            account_id: 42,
            additional_attributes: body.additional_attributes,
            meta: {
              sender: contact,
              channel: 'Channel::Api',
              hmac_verified: true,
            },
          }
          conversations.push(conversation)
          if (receive) {
            receive = false
            throw new Error(
              'Connection ended after Chatwoot created the conversation'
            )
          }
          return Response.json(conversation)
        }
        default: {
          const direct = /\/conversations\/(\d+)$/.exec(url.pathname)
          if (direct) {
            const conversation = conversations.find(
              (c) => c.id === Number(direct[1])
            )
            return conversation
              ? Response.json(conversation)
              : new Response(null, { status: 404 })
          }
          throw new Error(`Unexpected fixture path: ${url.pathname}`)
        }
      }
    })
  const reader = createChatwootReader(
    {
      origin: 'https://chatwoot.example',
      token: 'fixture-token',
      accountId: 42,
      inboxIds: new Set([7]),
    },
    fetcher
  )
  return { contacts, conversations, fetcher, reader }
}

it('retries a rate-limited conversation creation after the cooldown', async () => {
  await openTicket('ctest1', 10)
  const desk = fakeDesk({ rateLimit: true })
  expect(await processChatwootProvision(db, desk.reader, provision, 20)).toBe(
    'rate-limited'
  )
  expect(
    await processChatwootProvision(db, desk.reader, provision, 60_019)
  ).toBe('idle')
  expect(
    await processChatwootProvision(db, desk.reader, provision, 60_020)
  ).toBe('linked')
  expect(desk.conversations).toHaveLength(1)
})

it('checks for a missing conversation again before a staff-reviewed retry', async () => {
  const ticket = await openTicket('ctest1', 10)
  const desk = fakeDesk({ loseBeforeCreate: true })
  const config = {
    accountId: 42,
    inboxIds: new Set([7]),
    platformInboxId: 7,
    provision,
    reader: desk.reader,
  }
  await expect(
    processChatwootProvision(db, desk.reader, provision, 20)
  ).rejects.toThrow('before Chatwoot created')
  expect(await listChatwootRecovery(db, config, 900_020)).toEqual([
    expect.objectContaining({
      id: ticket.id,
      kind: 'conversation',
      canRetry: true,
    }),
  ])
  expect(
    await listChatwootRecovery(db, { ...config, provision: undefined }, 900_020)
  ).toEqual([
    expect.objectContaining({
      id: ticket.id,
      kind: 'conversation',
      canRetry: false,
    }),
  ])
  expect(
    await processChatwootProvision(db, desk.reader, provision, 60_020)
  ).toBe('awaiting-receipt')
  expect(
    await processChatwootProvision(db, desk.reader, provision, 900_019, {
      id: ticket.id,
      attemptedAt: 20,
    })
  ).toBe('idle')
  expect(
    await processChatwootProvision(db, desk.reader, provision, 900_020, {
      id: ticket.id,
      attemptedAt: 20,
    })
  ).toBe('queued')
  expect(await listChatwootRecovery(db, config, 900_020)).toEqual([
    expect.objectContaining({ id: ticket.id, kind: 'queued', canRetry: false }),
  ])
  expect(desk.conversations).toHaveLength(0)
  expect(
    await processChatwootProvision(db, desk.reader, provision, 900_021)
  ).toBe('linked')
  expect(desk.conversations).toHaveLength(1)
})

it('reuses a contact within one account and creates a separate conversation per ticket', async () => {
  await openTicket('ctest1', 10)
  await openTicket('ctest1', 11)
  await openTicket('ctest2', 12)
  const desk = fakeDesk()
  for (let i = 0; i < 3; i++)
    expect(await processChatwootProvision(db, desk.reader, provision, 20)).toBe(
      'linked'
    )
  expect(await processChatwootProvision(db, desk.reader, provision, 20)).toBe(
    'idle'
  )
  expect(desk.contacts).toHaveLength(2)
  expect(desk.conversations.map((c) => c.meta.sender.id)).toEqual([
    500, 500, 501,
  ])
  expect(
    new Set(
      desk.conversations.map((c) => c.additional_attributes.arcforge_ticket_ref)
    ).size
  ).toBe(3)
})

it('recovers a lost create response beyond the contact history limit', async () => {
  const ticket = await openTicket('ctest1', 10)
  const desk = fakeDesk({ loseResponse: true })
  await expect(
    processChatwootProvision(db, desk.reader, provision, 20)
  ).rejects.toThrow('Connection ended')
  const first = desk.conversations[0]!
  for (let offset = 1; offset <= 26; offset++)
    desk.conversations.push({
      ...first,
      id: first.id + offset,
      additional_attributes: { arcforge_ticket_ref: `other-ticket-${offset}` },
    })
  expect(await processChatwootProvision(db, desk.reader, provision, 20)).toBe(
    'idle'
  )
  expect(
    await processChatwootProvision(db, desk.reader, provision, 60_020)
  ).toBe('linked')
  expect(desk.conversations).toHaveLength(27)
  expect(
    await db
      .prepare(
        'SELECT conversation_id FROM support_chatwoot_links WHERE ticket_id = ?'
      )
      .bind(ticket.id)
      .first('conversation_id')
  ).toBe(100)
})

it('refuses to queue a retry when the exact reference points to multiple conversations', async () => {
  const ticket = await openTicket('ctest1', 10)
  const desk = fakeDesk({ loseResponse: true })
  await expect(
    processChatwootProvision(db, desk.reader, provision, 20)
  ).rejects.toThrow('Connection ended')
  desk.conversations.push({ ...desk.conversations[0]!, id: 101 })
  await expect(
    processChatwootProvision(db, desk.reader, provision, 900_020, {
      id: ticket.id,
      attemptedAt: 20,
    })
  ).rejects.toMatchObject({ status: 409 })
  expect(desk.conversations).toHaveLength(2)
  expect(
    await db.prepare('SELECT ticket_id FROM support_chatwoot_links').first()
  ).toBeNull()
})

it('shows an unlinked request in Staff after the inbox fails verification', async () => {
  const openedAt = 10
  const ticket = await openTicket('ctest1', openedAt)
  const desk = fakeDesk({ verify: false })
  const config = {
    accountId: 42,
    inboxIds: new Set([7]),
    platformInboxId: 7,
    provision,
    reader: desk.reader,
  }
  await expect(
    processChatwootProvision(db, desk.reader, provision, 20)
  ).rejects.toMatchObject({ status: 409 })
  expect(desk.contacts).toHaveLength(0)
  expect(desk.conversations).toHaveLength(0)
  const due = openedAt + CHATWOOT_REVIEW_DELAY
  expect(await listChatwootRecovery(db, config, due - 1)).toEqual([])
  expect(await listChatwootRecovery(db, config, due)).toEqual([
    {
      id: ticket.id,
      ticketId: ticket.id,
      account: 'ctest1',
      title: ticket.title,
      kind: 'queued',
      canRetry: false,
      attemptedAt: null,
      conversationId: null,
      contactId: null,
      excerpt: null,
    },
  ])
  // The Platform inbox still has work queued when the identity key is missing.
  expect(
    await listChatwootRecovery(db, { ...config, provision: undefined }, due)
  ).toHaveLength(1)
  expect(
    await processChatwootProvision(db, fakeDesk().reader, provision, due)
  ).toBe('linked')
  expect(await listChatwootRecovery(db, config, due)).toEqual([])
})

it('keeps open requests ahead of waiting requests in the recovery list', async () => {
  const closed = await openTicket('ctest1', 10)
  const waiting = await openTicket('ctest1', 11)
  const open = await openTicket('ctest1', 12)
  await setState(
    db,
    closed.id,
    'closed',
    { by: 'desk', name: 'Sam', kind: 'staff' },
    20
  )
  await setState(
    db,
    waiting.id,
    'waiting',
    { by: 'desk', name: 'Sam', kind: 'staff' },
    20
  )
  const config = {
    accountId: 42,
    inboxIds: new Set([7]),
    platformInboxId: 7,
    provision,
    reader: fakeDesk().reader,
  }
  expect(
    (await listChatwootRecovery(db, config, 900_020)).map((send) => send.id)
  ).toEqual([open.id, waiting.id])
})

it('recovers a lost receipt from the exact conversation reported by a webhook', async () => {
  const ticket = await openTicket('ctest1', 10)
  const desk = fakeDesk({ loseResponse: true })
  await expect(
    processChatwootProvision(db, desk.reader, provision, 20)
  ).rejects.toThrow('Connection ended')
  await enqueueChatwootConversation(db, {
    accountId: 42,
    inboxId: 7,
    conversationId: 100,
  })
  expect(await processChatwootInbound(db, desk.reader, 7)).toBe('linked')
  expect(desk.conversations).toHaveLength(1)
  expect(
    await db
      .prepare(
        'SELECT conversation_id FROM support_chatwoot_links WHERE ticket_id = ?'
      )
      .bind(ticket.id)
      .first('conversation_id')
  ).toBe(100)
})

it('inspects an existing console request without initiating a retry', async () => {
  const t = await openTicket('ctest1', 10)
  await expect(provisionStatus(db, 'ctest2', t.id)).rejects.toMatchObject({
    status: 404,
  })
  expect(await provisionStatus(db, 'ctest1', t.id)).toEqual({
    status: 'queued',
    state: 'open',
  })
  await db
    .prepare(
      'UPDATE support_chatwoot_provision SET attempted_at=20 WHERE ticket_id=?'
    )
    .bind(t.id)
    .run()
  expect(await provisionStatus(db, 'ctest1', t.id)).toEqual({
    status: 'check_receipt',
    state: 'open',
  })
  await db
    .prepare('DELETE FROM support_chatwoot_provision WHERE ticket_id=?')
    .bind(t.id)
    .run()
  expect(await provisionStatus(db, 'ctest1', t.id)).toEqual({
    status: 'no_record',
    state: 'open',
  })
  expect(
    await db.prepare('SELECT ticket_id FROM support_chatwoot_provision').first()
  ).toBeNull()
})
