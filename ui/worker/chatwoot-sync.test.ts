import { createHash, createHmac } from 'node:crypto'
import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { createChatwootReader } from './chatwoot-api'
import { claimChatwootTicket, issueChatwootClaim } from './chatwoot-claims'
import { processChatwootDelivery } from './chatwoot-delivery'
import {
  enqueueChatwootConversation,
  enqueueChatwootRecheck,
} from './chatwoot-inbound'
import { linkChatwootTicket } from './chatwoot-links'
import { listChatwootRecovery, retryChatwootSend } from './chatwoot-recovery'
import { processChatwootStatus } from './chatwoot-status'
import {
  CHATWOOT_INBOUND_CRON,
  flushChatwootInbound,
  processChatwootInbound,
} from './chatwoot-sync'
import type { ConsoleDb } from './db'
import worker, { handleApi, type Env } from './index'
import type { AccountsDirectory } from './keycloak'
import { migratedD1 } from './pg/d1-migrated'
import {
  createTicket,
  renameTicket,
  getTicket,
  reply,
  setState,
  updateCustomerState,
  ticketMessages,
  ticketMessagePage,
} from './support-tickets'

const ref = { accountId: 42, inboxId: 7, conversationId: 113 }
const scope = { accountId: ref.accountId, inboxIds: new Set([ref.inboxId]) }
const fixtureIdentifier = `arcforge-${createHash('sha256')
  .update(JSON.stringify(['ctest1', 'fixture-user']))
  .digest('hex')}`
let fixture: Awaited<ReturnType<typeof migratedD1>>
let db: ConsoleDb

beforeAll(async () => {
  fixture = await migratedD1('chatwoot-sync')
  db = fixture.d1
}, 60_000)

afterAll(async () => {
  await fixture?.dispose()
})

beforeEach(async () => {
  for (const table of [
    'support_chatwoot_claims',
    'support_chatwoot_delivery',
    'support_chatwoot_inbound',
    'support_chatwoot_links',
    'support_chatwoot_webhook_receipts',
    'support_messages',
    'support_tickets',
  ])
    await db.prepare(`DELETE FROM ${table}`).run()
})

function ticket(account = 'ctest1') {
  return createTicket(
    db,
    {
      account,
      box: null,
      originBox: null,
      title: 'Console support request',
      body: 'Customer asks for help.',
      by: 'fixture-user',
      name: 'Customer',
      kind: 'customer',
    },
    1797088000000
  )
}

function message(id: number, body: string, privateMessage = false) {
  return {
    id,
    inbox_id: 7,
    conversation_id: 113,
    private: privateMessage,
    message_type: 1,
    content_type: 'text',
    content: body,
    created_at: 1797089000 + id,
  }
}

function emailReply(
  id: number,
  body: string,
  to = 'customer@example.test',
  cc: string[] = []
) {
  return {
    ...message(id, body),
    content_attributes: { to_emails: [to], cc_emails: cc },
  }
}

function chatwoot() {
  let snapshot = {
    id: 113,
    account_id: 42,
    inbox_id: 7,
    status: 'resolved',
    updated_at: 1797089000.25,
    custom_attributes: { existing: 'keep' } as Record<string, string>,
    additional_attributes: { mail_subject: '' },
    last_non_activity_message: {
      conversation: { contact_inbox: { source_id: '+61400000001' } },
    },
    meta: {
      sender: {
        id: 500,
        email: 'customer@example.test',
        phone_number: '+61400000001',
        identifier: fixtureIdentifier,
      },
      channel: 'Channel::Api',
      hmac_verified: true,
    },
  }
  let messages = [
    message(1, 'Staff replied.'),
    message(2, 'Private staff note.', true),
  ]
  let duringRead: (() => Promise<void>) | undefined
  let dropReply = false
  let requiresIdentity = true
  let rateLimitReply = false
  let loseBeforeSend = false
  let afterStatusWrite: (() => Promise<void>) | undefined
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async (input, init) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/inboxes/7'))
        return Response.json({
          id: 7,
          channel_type: 'Channel::Api',
          hmac_mandatory: requiresIdentity,
        })
      if (url.pathname.endsWith('/custom_attributes')) {
        expect(init?.method).toBe('POST')
        const body = JSON.parse(String(init?.body))
        expect(body.merge).toBe(true)
        snapshot.custom_attributes = {
          ...snapshot.custom_attributes,
          ...body.custom_attributes,
        }
        return new Response(null, { status: 204 })
      }
      if (url.pathname.endsWith('/toggle_status')) {
        expect(init?.method).toBe('POST')
        const { status } = JSON.parse(String(init?.body))
        snapshot = { ...snapshot, status, updated_at: snapshot.updated_at + 1 }
        const callback = afterStatusWrite
        afterStatusWrite = undefined
        await callback?.()
        return Response.json({ current_status: status })
      }
      if (!url.pathname.endsWith('/messages')) return Response.json(snapshot)
      if (init?.method === 'POST') {
        if (loseBeforeSend) {
          loseBeforeSend = false
          throw new Error(
            'Connection stopped before Chatwoot accepted the message'
          )
        }
        if (rateLimitReply) {
          rateLimitReply = false
          return new Response(null, { status: 429 })
        }
        const body = JSON.parse(String(init.body))
        const accepted = {
          ...message(100, body.content, body.private),
          message_type: body.message_type === 'outgoing' ? 1 : 0,
          source_id: body.source_id,
        }
        messages.push(accepted)
        if (dropReply)
          throw new Error('Chatwoot accepted before the connection ended')
        return Response.json(accepted)
      }
      if (duringRead) {
        const callback = duringRead
        duringRead = undefined
        await callback()
      }
      return Response.json({
        payload: url.searchParams.has('before') ? [] : messages,
      })
    })
  return {
    reader: createChatwootReader(
      {
        origin: 'https://chatwoot.example',
        token: 'fixture-token',
        destinationKey: 'fixture-destination-key',
        accountId: 42,
        inboxIds: new Set([7]),
      },
      fetcher
    ),
    setStatus(status: string, updatedAt: number) {
      snapshot = { ...snapshot, status, updated_at: updatedAt }
    },
    setMessages(value: ReturnType<typeof message>[]) {
      messages = value
    },
    setContact(id: number) {
      snapshot = {
        ...snapshot,
        meta: { ...snapshot.meta, sender: { ...snapshot.meta.sender, id } },
      }
    },
    setVerifiedIdentity(identifier: string, verified: boolean) {
      snapshot = {
        ...snapshot,
        meta: {
          ...snapshot.meta,
          sender: { ...snapshot.meta.sender, identifier },
          hmac_verified: verified,
        },
      }
    },
    setIdentityRequired(required: boolean) {
      requiresIdentity = required
    },
    setContactAddress(email: string, phone_number: string) {
      snapshot = {
        ...snapshot,
        meta: {
          ...snapshot.meta,
          sender: { ...snapshot.meta.sender, email, phone_number },
        },
      }
    },
    setSmsDestination(sourceId: string) {
      snapshot = {
        ...snapshot,
        last_non_activity_message: {
          conversation: { contact_inbox: { source_id: sourceId } },
        },
      }
    },
    setChannel(channel: string) {
      snapshot = { ...snapshot, meta: { ...snapshot.meta, channel } }
    },
    setMailSubject(subject: string) {
      snapshot = {
        ...snapshot,
        additional_attributes: { mail_subject: subject },
      }
    },
    dropMessageReceipt() {
      dropReply = true
    },
    rejectMessageOnce() {
      rateLimitReply = true
    },
    loseFirstSend() {
      loseBeforeSend = true
    },
    onMessageRead(callback: () => Promise<void>) {
      duringRead = callback
    },
    onStatusWrite(callback: () => Promise<void>) {
      afterStatusWrite = callback
    },
    attrs: () => snapshot.custom_attributes,
    statusWrites: () =>
      fetcher.mock.calls.flatMap(([url, init]) =>
        String(url).endsWith('/toggle_status')
          ? [JSON.parse(String(init?.body)).status]
          : []
      ),
    fetcher,
  }
}

it('links one email conversation after a signed-in account redeems its code', async () => {
  const desk = chatwoot()
  desk.setChannel('Channel::Email')
  const issued = await issueChatwootClaim(db, desk.reader, {
    accountId: ref.accountId,
    conversationId: ref.conversationId,
  })
  const input = {
    code: issued.code,
    account: 'ctest1',
    uid: 'signed-user',
    name: 'Customer',
  }
  expect(issued.channel).toBe('email')
  const stored = await db
    .prepare('SELECT code_digest FROM support_chatwoot_claims')
    .first<{ code_digest: string }>()
  expect(stored?.code_digest).toMatch(/^[a-f0-9]{64}$/)
  expect(stored?.code_digest).not.toContain(issued.code)
  const codeMessage = emailReply(2, `Link this request with ${issued.code}`)
  desk.setMessages([codeMessage, emailReply(1, 'Staff replied.')])
  const claims = await Promise.allSettled([
    claimChatwootTicket(db, desk.reader, input),
    claimChatwootTicket(db, desk.reader, { ...input, account: 'ctest2' }),
  ])
  const accepted = claims.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : []
  )
  expect(accepted).toHaveLength(1)
  const id = accepted[0]!.id
  expect((await getTicket(db, id))?.openedBy).toBe('signed-user')
  expect(await processChatwootInbound(db, desk.reader)).toBe('processed')
  expect(await ticketMessages(db, id)).toEqual([
    expect.objectContaining({ body: 'Staff replied.' }),
    expect.objectContaining({ body: codeMessage.content }),
  ])
  await expect(issueChatwootClaim(db, desk.reader, ref)).rejects.toThrow(
    'already linked'
  )
})

it('links only after staff send the code exclusively to the verified email', async () => {
  const desk = chatwoot()
  desk.setChannel('Channel::Email')
  const claimedBy = { account: 'ctest1', uid: 'signed-user', name: 'Customer' }
  const { code } = await issueChatwootClaim(db, desk.reader, ref)
  const redeem = () =>
    claimChatwootTicket(db, desk.reader, { ...claimedBy, code })
  await expect(redeem()).rejects.toThrow('invalid')
  desk.setMessages([emailReply(2, code, 'supplier@example.test')])
  await expect(redeem()).rejects.toThrow('invalid')
  desk.setMessages([
    emailReply(4, code),
    emailReply(3, code, 'customer@example.test', ['supplier@example.test']),
    emailReply(2, code, 'supplier@example.test'),
  ])
  await expect(redeem()).rejects.toThrow('invalid')
  const forwardedCode = {
    ...emailReply(5, 'See the prior email', 'supplier@example.test'),
    content_attributes: {
      forwarded_message_id: 4,
      to_emails: ['supplier@example.test'],
    },
  }
  desk.setMessages([forwardedCode, emailReply(4, code)])
  await expect(redeem()).rejects.toThrow('invalid')
  const wrongSubject = {
    ...emailReply(6, 'Check the subject', 'supplier@example.test'),
    content_attributes: {
      to_emails: ['supplier@example.test'],
      email: { subject: code },
    },
  }
  desk.setMessages([wrongSubject, emailReply(4, code)])
  await expect(redeem()).rejects.toThrow('invalid')
  const fresh = await issueChatwootClaim(db, desk.reader, ref)
  desk.setMessages([emailReply(6, fresh.code), emailReply(4, code)])
  await expect(
    claimChatwootTicket(db, desk.reader, { ...claimedBy, code: fresh.code })
  ).resolves.toHaveProperty('id')
})

it('links an email through the staff and customer routes and reconciles signed close and reopen events', async () => {
  const desk = chatwoot()
  vi.stubGlobal('fetch', desk.fetcher)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const origin = 'https://platform.example'
  const account = 'ctest1'
  const otherAccount = 'ctest2'
  const staffAccount = 'cstaf0'
  const staff = 'staff-user'
  const customer = 'signed-user'
  const teammate = 'teammate-user'
  const env = {
    CHECKOUT_DB: fixture.d1,
    CONSOLE_ORIGIN: origin,
    STAFF_ACCOUNT_ID: staffAccount,
    CHATWOOT_BRIDGE_URL: 'https://chatwoot.example',
    CHATWOOT_BRIDGE_API_TOKEN: 'fixture-token',
    CHATWOOT_BRIDGE_ACCOUNT_ID: '42',
    CHATWOOT_BRIDGE_INBOX_IDS: '7',
    CHATWOOT_BRIDGE_DESTINATION_KEY: 'fixture-destination-key',
    CHATWOOT_WEBHOOK_SECRET: 'fixture-webhook',
  } as Env
  const directory = {
    roleOf: async (id, uid) => {
      if (id === staffAccount && uid === staff) return 'owner'
      if (id === account && (uid === customer || uid === teammate))
        return 'member'
      if (id === otherAccount && uid === teammate) return 'owner'
      return null
    },
  } satisfies Pick<AccountsDirectory, 'roleOf'>
  const call = (uid: string, path: string, body?: object) => {
    const data = body ? JSON.stringify(body) : undefined
    return handleApi(
      new Request(
        origin + path,
        data
          ? {
              method: 'POST',
              body: data,
              headers: {
                origin,
                'content-type': 'application/json',
                'content-length': String(data.length),
              },
            }
          : undefined
      ),
      env,
      {
        verify: async () => ({
          uid,
          name: 'Tester',
          email: 'customer@example.test',
          orgs: [uid === staff ? staffAccount : account],
        }),
        directory: directory as AccountsDirectory,
      }
    )
  }
  const reconcile = () =>
    worker.scheduled(
      { cron: CHATWOOT_INBOUND_CRON } as ScheduledController,
      env
    )
  const statusEvent = async (status: string) => {
    const body = JSON.stringify({
      event: 'conversation_status_changed',
      id: ref.conversationId,
      account_id: ref.accountId,
      inbox_id: ref.inboxId,
      status,
    })
    const timestamp = Math.floor(Date.now() / 1000)
    const signature = createHmac('sha256', env.CHATWOOT_WEBHOOK_SECRET!)
      .update(timestamp + '.' + body)
      .digest('hex')
    const received = await worker.fetch(
      new Request(origin + '/webhooks/chatwoot', {
        method: 'POST',
        body,
        headers: {
          'X-Chatwoot-Timestamp': String(timestamp),
          'X-Chatwoot-Signature': 'sha256=' + signature,
        },
      }),
      env
    )
    expect(received.status).toBe(204)
    await reconcile()
  }
  desk.setChannel('Channel::Email')
  desk.setMailSubject('  Cannot\n finish setup  ')
  desk.setStatus('open', 1797089000.5)
  const firstEmail = {
    ...message(1, 'I cannot finish setup.'),
    message_type: 0,
    content_type: 'incoming_email',
    content_attributes: { email: { from: ['customer@example.test'] } },
  }
  const staffReply = emailReply(3, 'Try the updated setup link.')
  const staffForward = {
    ...message(4, 'Internal escalation for the supplier'),
    content_attributes: {
      forwarded_message_id: 1,
      to_emails: ['customer@example.test'],
    },
  }
  const issue = await call(staff, '/api/staff/tickets/issue-claim', ref)
  expect(issue.status).toBe(201)
  const { code } = await issue.json<{ code: string }>()
  const codeMessage = emailReply(2, `Link this request with ${code}`)
  desk.setMessages([codeMessage, firstEmail])
  const requests = `/api/accounts/${account}/tickets`
  const claim = await call(customer, requests + '/claim', { code })
  expect(claim.status).toBe(201)
  const {
    ticket: { id },
  } = await claim.json<{ ticket: { id: string } }>()
  const path = `${requests}/${id}`
  await reconcile()
  const initial = await call(customer, path)
  expect(initial.status).toBe(200)
  expect(await initial.json()).toMatchObject({
    ticket: {
      title: 'Cannot finish setup',
      channel: 'email',
      state: 'open',
      account,
    },
    messages: [{ body: firstEmail.content }, { body: codeMessage.content }],
  })
  expect((await call(teammate, path)).status).toBe(404)
  expect(
    (await call(teammate, `/api/accounts/${otherAccount}/tickets/${id}`)).status
  ).toBe(404)

  desk.setMessages([staffForward, staffReply, codeMessage, firstEmail])
  desk.setStatus('resolved', 1797089004.5)
  await statusEvent('resolved')
  const closed = await call(customer, requests)
  expect(closed.status).toBe(200)
  expect(await closed.json()).toMatchObject({
    tickets: [
      {
        id,
        state: 'closed',
        channel: 'email',
        closedBy: { name: 'Arc Forge Support', kind: 'staff' },
      },
    ],
  })

  const followup = {
    ...message(5, 'The setup still fails.\n\n> Try the updated setup link.'),
    message_type: 0,
    content_type: 'incoming_email',
    content_attributes: {
      email: {
        from: ['customer@example.test'],
        text_content: { quoted: 'The setup still fails.' },
      },
    },
  }
  const htmlFollowup = {
    ...message(6, 'I also tried a different browser.\n\n> Previous reply'),
    message_type: 0,
    content_type: 'incoming_email',
    content_attributes: {
      email: {
        from: ['customer@example.test'],
        text_content: {},
        html_content: {
          full: '<p>I also tried a different browser.</p>',
          quoted: 'I also tried a different browser.',
        },
      },
    },
  }
  desk.setMessages([
    emailReply(9, 'Supplier contract details', 'supplier@example.test'),
    {
      ...firstEmail,
      id: 8,
      content: 'Someone else replied',
      content_attributes: { email: { from: ['supplier@example.test'] } },
    },
    message(7, 'No recipient information'),
    htmlFollowup,
    followup,
    staffForward,
    staffReply,
    codeMessage,
    firstEmail,
  ])
  desk.setStatus('open', 1797089009.5)
  await statusEvent('open')
  const reopened = await call(customer, path)
  expect(reopened.status).toBe(200)
  const thread = await reopened.json<{
    ticket: { state: string }
    messages: { body: string; kind: string }[]
  }>()
  expect(thread.ticket.state).toBe('open')
  expect(
    thread.messages.map(({ body, kind }) => ({
      body,
      kind,
    }))
  ).toEqual([
    { body: firstEmail.content, kind: 'customer' },
    { body: codeMessage.content, kind: 'staff' },
    { body: staffReply.content, kind: 'staff' },
    { body: 'The setup still fails.', kind: 'customer' },
    { body: 'I also tried a different browser.', kind: 'customer' },
  ])
})

it('replaces an SMS code and rejects expiry or changes to the remote contact', async () => {
  const desk = chatwoot()
  await expect(issueChatwootClaim(db, desk.reader, ref)).rejects.toThrow(
    'email or SMS'
  )
  desk.setChannel('Channel::TwilioSms')
  const first = await issueChatwootClaim(db, desk.reader, ref)
  const reissued = await issueChatwootClaim(db, desk.reader, ref)
  const input = { account: 'ctest1', uid: 'signed-user', name: 'Customer' }
  await expect(
    claimChatwootTicket(db, desk.reader, { ...input, code: first.code })
  ).rejects.toThrow('invalid')
  await expect(
    claimChatwootTicket(
      db,
      desk.reader,
      { ...input, code: reissued.code },
      reissued.expiresAt
    )
  ).rejects.toThrow('invalid')
  desk.setContact(999)
  await expect(
    claimChatwootTicket(db, desk.reader, { ...input, code: reissued.code })
  ).rejects.toThrow('invalid')
  expect(await processChatwootInbound(db, desk.reader)).toBe('idle')
})

it.each(['Channel::Email', 'Channel::TwilioSms'])(
  'requires a fresh code when the destination changes on the same %s contact',
  async (channel) => {
    const desk = chatwoot()
    desk.setChannel(channel)
    const issued = await issueChatwootClaim(db, desk.reader, ref)
    if (channel === 'Channel::Email') {
      desk.setContactAddress('new@example.test', '+61400000001')
    } else {
      desk.setSmsDestination('+61400000002')
    }
    const input = { account: 'ctest1', uid: 'signed-user', name: 'Customer' }
    await expect(
      claimChatwootTicket(db, desk.reader, { ...input, code: issued.code })
    ).rejects.toThrow('invalid')

    const { code } = await issueChatwootClaim(db, desk.reader, ref)
    if (channel === 'Channel::Email')
      desk.setMessages([emailReply(2, code, 'new@example.test')])
    await expect(
      claimChatwootTicket(db, desk.reader, { ...input, code })
    ).resolves.toHaveProperty('id')
    expect(
      await db
        .prepare('SELECT address_proof FROM support_chatwoot_claims')
        .first()
    ).toEqual({ address_proof: null })
  }
)

it('accepts an SMS code after the profile phone changes if the inbox destination is unchanged', async () => {
  const desk = chatwoot()
  desk.setChannel('Channel::TwilioSms')
  const { code } = await issueChatwootClaim(db, desk.reader, ref)
  desk.setContactAddress('customer@example.test', '+61400000002')
  await expect(
    claimChatwootTicket(db, desk.reader, {
      code,
      account: 'ctest1',
      uid: 'signed-user',
      name: 'Customer',
    })
  ).resolves.toHaveProperty('id')
})

it.each(['inbound', 'delivery', 'status'])(
  'holds a linked SMS ticket after its destination changes during %s',
  async (flow) => {
    const desk = chatwoot()
    desk.setChannel('Channel::TwilioSms')
    const { code } = await issueChatwootClaim(db, desk.reader, ref)
    const { id } = await claimChatwootTicket(db, desk.reader, {
      code,
      account: 'ctest1',
      uid: 'signed-user',
      name: 'Customer',
    })
    expect(await processChatwootInbound(db, desk.reader)).toBe('processed')
    const now = Date.now()
    const linked = (await getTicket(db, id))!
    desk.setSmsDestination('+61400000002')
    desk.setMessages([message(5, 'Message for the new destination')])
    if (flow === 'delivery') {
      await reply(
        db,
        linked,
        {
          by: 'signed-user',
          name: 'Customer',
          kind: 'customer',
          body: 'Message from original customer',
          state: linked.state,
        },
        now
      )
      expect(
        await processChatwootDelivery(db, desk.reader, scope, 0, now)
      ).toBe('held')
    } else if (flow === 'status') {
      await setState(
        db,
        id,
        'open',
        { by: 'desk', name: 'Sam', kind: 'staff' },
        now,
        true
      )
      expect(await processChatwootStatus(db, desk.reader, scope, 0, now)).toBe(
        'held'
      )
    } else {
      await enqueueChatwootConversation(db, ref)
      expect(await processChatwootInbound(db, desk.reader)).toBe('held')
    }
    expect(
      desk.fetcher.mock.calls.some(([, request]) => request?.method === 'POST')
    ).toBe(false)
    const deskConfig = {
      ...scope,
      reader: desk.reader,
      platformInboxId: 0,
      provision: undefined,
    }
    expect(await listChatwootRecovery(db, deskConfig)).toEqual([
      expect.objectContaining({
        kind: 'destination',
        ticketId: id,
        conversationId: ref.conversationId,
      }),
    ])
    desk.setSmsDestination('+61400000001')
    await enqueueChatwootConversation(db, ref)
    expect(await processChatwootInbound(db, desk.reader)).toBe('held')
    expect(
      (await ticketMessages(db, id)).map((message) => message.body)
    ).not.toContain('Message for the new destination')
  }
)

it('delivers a Platform reply on a linked SMS request as one staff note', async () => {
  const desk = chatwoot()
  desk.setChannel('Channel::TwilioSms')
  const { code } = await issueChatwootClaim(db, desk.reader, ref)
  const { id } = await claimChatwootTicket(db, desk.reader, {
    code,
    account: 'ctest1',
    uid: 'signed-user',
    name: 'Customer',
  })
  const linked = (await getTicket(db, id))!
  expect(linked.channel).toBe('sms')
  const now = Date.now()
  await reply(
    db,
    linked,
    {
      by: 'signed-user',
      name: 'Customer',
      kind: 'customer',
      body: 'The problem is still happening.',
      state: 'open',
      syncStatusInChatwoot: true,
    },
    now
  )
  expect(await processChatwootStatus(db, desk.reader, scope, 0, now)).toBe(
    'idle'
  )
  desk.dropMessageReceipt()
  await expect(
    processChatwootDelivery(db, desk.reader, scope, 0, now)
  ).rejects.toThrow('connection ended')
  expect(
    await processChatwootDelivery(db, desk.reader, scope, 0, now + 60_000)
  ).toBe('delivered')
  expect(
    await processChatwootStatus(db, desk.reader, scope, 0, now + 60_001)
  ).toBe('synced')
  const notePosts = desk.fetcher.mock.calls.filter(
    ([url, request]) =>
      String(url).endsWith('/messages') && request?.method === 'POST'
  )
  expect(notePosts).toHaveLength(1)
  expect(JSON.parse(String(notePosts[0]?.[1]?.body))).toMatchObject({
    content:
      'Customer replied in Platform Support:\n\nThe problem is still happening.',
    private: true,
    message_type: 'outgoing',
  })
  await processChatwootInbound(db, desk.reader)
  expect((await ticketMessages(db, id)).map(({ body }) => body)).toEqual([
    'Staff replied.',
    'The problem is still happening.',
  ])
})

it('delivers queued messages before status and recovers a lost status receipt', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  const now = Date.now()
  await setState(
    db,
    initial.id,
    'waiting',
    { by: 'desk', name: 'Sam', kind: 'staff' },
    now,
    true
  )
  expect(
    await processChatwootStatus(db, desk.reader, scope, ref.inboxId, now)
  ).toBe('idle')
  expect(
    await processChatwootDelivery(db, desk.reader, scope, ref.inboxId, now)
  ).toBe('delivered')
  desk.onStatusWrite(async () => {
    throw new Error('lost status receipt')
  })
  await expect(
    processChatwootStatus(db, desk.reader, scope, ref.inboxId, now)
  ).rejects.toThrow('lost status receipt')
  expect(
    await processChatwootStatus(
      db,
      desk.reader,
      scope,
      ref.inboxId,
      now + 60_000
    )
  ).toBe('synced')
  expect(
    await processChatwootStatus(
      db,
      desk.reader,
      scope,
      ref.inboxId,
      now + 60_001
    )
  ).toBe('idle')
  expect(desk.statusWrites()).toEqual(['pending'])
})

it('holds a Platform change against inbound replay and sends a newer local change after the first lease', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  const now = Date.now()
  await setState(
    db,
    initial.id,
    'waiting',
    { by: 'desk', name: 'Sam', kind: 'staff' },
    now,
    true
  )
  await enqueueChatwootConversation(db, ref)
  expect(await processChatwootInbound(db, desk.reader)).toBe('processed')
  expect((await getTicket(db, initial.id))?.state).toBe('waiting')
  expect(await ticketMessages(db, initial.id)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ body: 'Staff replied.' }),
    ])
  )
  desk.onStatusWrite(async () => {
    await setState(
      db,
      initial.id,
      'open',
      { by: 'desk', name: 'Sam', kind: 'staff' },
      now + 1,
      true
    )
    expect(
      await processChatwootStatus(db, desk.reader, scope, 0, now + 1)
    ).toBe('idle')
  })
  await processChatwootStatus(db, desk.reader, scope, 0, now)
  expect(await processChatwootStatus(db, desk.reader, scope, 0, now + 1)).toBe(
    'synced'
  )
  expect(desk.statusWrites()).toEqual(['pending', 'open'])
  desk.setStatus('resolved', 1797089000.25)
  await enqueueChatwootConversation(db, ref)
  await processChatwootInbound(db, desk.reader)
  expect((await getTicket(db, initial.id))?.state).toBe('open')
  desk.setStatus('resolved', 1797089003.25)
  await enqueueChatwootConversation(db, ref)
  await processChatwootInbound(db, desk.reader)
  const closed = (await getTicket(db, initial.id))!
  expect(closed).toMatchObject({
    state: 'closed',
    closedBy: { name: 'Arc Forge Support', kind: 'staff' },
  })
  // A customer's reopen clears the name. Their close survives the desk's echo.
  const customer = { by: 'u1', name: 'Jordan', kind: 'customer' } as const
  expect(await updateCustomerState(db, closed, 'open', customer, true)).toBe(
    true
  )
  const open = (await getTicket(db, initial.id))!
  expect(open.closedBy).toBeUndefined()
  expect(await updateCustomerState(db, open, 'closed', customer, true)).toBe(
    true
  )
  const later = Date.now() + 1000
  expect(await processChatwootStatus(db, desk.reader, scope, 0, later)).toBe(
    'synced'
  )
  await enqueueChatwootConversation(db, ref)
  await processChatwootInbound(db, desk.reader)
  expect((await getTicket(db, initial.id))?.closedBy).toMatchObject({
    name: 'Jordan',
    kind: 'customer',
  })
})

it('does not send status to a reassigned Chatwoot contact', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  const now = Date.now()
  await setState(
    db,
    initial.id,
    'open',
    { by: 'desk', name: 'Sam', kind: 'staff' },
    now,
    true
  )
  desk.setContact(123)
  await expect(
    processChatwootStatus(db, desk.reader, scope, 0, now)
  ).resolves.toBe('held')
  expect(desk.statusWrites()).toEqual([])
})

it('keeps new replies visible and writable after a long external history is imported', async () => {
  const initial = await ticket()
  await reply(db, initial, {
    by: 'fixture-user',
    name: 'Customer',
    kind: 'customer',
    body: 'Before the import',
    state: 'open',
  })
  await db
    .prepare(
      `
    WITH RECURSIVE replies(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM replies WHERE n < 201)
    INSERT INTO support_messages (ticket_id, author_uid, author_name, author_kind, body, at)
    SELECT ?, 'chatwoot:42:7', 'Support', 'staff', 'Earlier reply ' || n, 100 FROM replies
  `
    )
    .bind(initial.id)
    .run()
  await reply(db, initial, {
    by: 'fixture-user',
    name: 'Customer',
    kind: 'customer',
    body: 'After the import',
    state: 'open',
  })
  const newest = await ticketMessagePage(db, initial.id)
  expect(newest.messages).toHaveLength(200)
  expect(newest.messages.slice(-2).map(({ body }) => body)).toEqual([
    'Before the import',
    'After the import',
  ])
  expect(newest.before).toBeTruthy()
  const oldest = await ticketMessagePage(
    db,
    initial.id,
    undefined,
    undefined,
    newest.before
  )
  expect(oldest.messages.map(({ body }) => body)).toEqual([
    'Earlier reply 1',
    'Earlier reply 2',
    'Earlier reply 3',
    'Earlier reply 4',
  ])
  expect(oldest.before).toBeUndefined()
})

it('retries a rejected message after the cooldown using the same source ID', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  desk.rejectMessageOnce()
  expect(await processChatwootDelivery(db, desk.reader, scope, 7, 100)).toBe(
    'rate-limited'
  )
  expect(await processChatwootDelivery(db, desk.reader, scope, 7, 60_099)).toBe(
    'idle'
  )
  expect(await processChatwootDelivery(db, desk.reader, scope, 7, 60_100)).toBe(
    'delivered'
  )
  const writes = desk.fetcher.mock.calls.filter(
    ([, request]) => request?.method === 'POST'
  )
  expect(writes).toHaveLength(2)
  expect(writes[0]?.[1]?.body).toBe(writes[1]?.[1]?.body)
})

it('surfaces an absent receipt and only releases it for resend after staff review', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  const now = Date.now()
  await setState(
    db,
    initial.id,
    'waiting',
    { by: 'desk', name: 'Sam', kind: 'staff' },
    now,
    true
  )
  desk.loseFirstSend()
  const config = {
    ...scope,
    reader: desk.reader,
    platformInboxId: 7,
    provision: undefined,
  }
  await expect(
    processChatwootDelivery(db, desk.reader, scope, 7, now)
  ).rejects.toThrow('before Chatwoot accepted')
  expect(
    await processChatwootDelivery(db, desk.reader, scope, 7, now + 60_000)
  ).toBe('awaiting-receipt')
  expect(await listChatwootRecovery(db, config, now + 899_999)).toEqual([])
  const reviewedAt = now + 900_000
  const [send] = await listChatwootRecovery(db, config, reviewedAt)
  expect(send).toMatchObject({
    kind: 'message',
    ticketId: initial.id,
    conversationId: ref.conversationId,
  })
  expect(
    await processChatwootStatus(db, desk.reader, scope, 7, reviewedAt)
  ).toBe('synced')
  expect(
    await retryChatwootSend(
      db,
      config,
      'message',
      send?.id,
      now - 1,
      reviewedAt
    )
  ).toBe('idle')
  expect(
    await retryChatwootSend(
      db,
      config,
      'message',
      send?.id,
      send?.attemptedAt,
      reviewedAt
    )
  ).toBe('queued')
  expect(
    await processChatwootStatus(db, desk.reader, scope, 7, reviewedAt)
  ).toBe('idle')
  expect(
    await retryChatwootSend(
      db,
      config,
      'message',
      send?.id,
      send?.attemptedAt,
      reviewedAt
    )
  ).toBe('idle')
  expect(
    await processChatwootDelivery(db, desk.reader, scope, 7, reviewedAt)
  ).toBe('delivered')
  expect(
    await processChatwootStatus(db, desk.reader, scope, 7, reviewedAt)
  ).toBe('synced')
  expect(await listChatwootRecovery(db, config, reviewedAt)).toEqual([])
})

it('checks the longest-waiting receipt first even when another message has a lower ID', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  const now = Date.now()
  await reply(
    db,
    initial,
    {
      by: 'fixture-user',
      name: 'Customer',
      kind: 'customer',
      body: 'Later Platform reply.',
      state: 'open',
    },
    now
  )
  const [earlier, later] = await ticketMessages(db, initial.id)
  const earlierSource = `arcforge-message:${crypto.randomUUID()}`
  const laterSource = `arcforge-message:${crypto.randomUUID()}`
  const attempt = db.prepare(
    'INSERT INTO support_chatwoot_delivery (message_id, source_id, attempted_at, check_at) VALUES (?, ?, ?, ?)'
  )
  await db.batch([
    attempt.bind(earlier!.id, earlierSource, now - 60_000, now),
    attempt.bind(later!.id, laterSource, now - 60_001, now - 1),
  ])
  const receipt = {
    ...message(170, later!.body),
    message_type: 0,
    source_id: laterSource,
  }
  desk.setMessages([receipt])
  expect(await processChatwootDelivery(db, desk.reader, scope, 7, now)).toBe(
    'delivered'
  )
  const saved = await db
    .prepare(
      'SELECT message_id FROM support_chatwoot_delivery WHERE remote_message_id = 170'
    )
    .first('message_id')
  expect(saved).toBe(later!.id)
})

it('repairs a missed webhook and gives a recently reconciled ticket a cooldown', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  await processChatwootInbound(db, desk.reader)
  desk.setStatus('open', 1797089009)
  desk.setMessages([
    message(9, 'A later reply whose webhook was lost.'),
    message(10, 'Staff note', true),
  ])

  const env = {
    CHATWOOT_BRIDGE_URL: 'https://chatwoot.example',
    CHATWOOT_BRIDGE_API_TOKEN: 'fixture-token',
    CHATWOOT_BRIDGE_ACCOUNT_ID: '42',
    CHATWOOT_BRIDGE_INBOX_IDS: '7',
    CHATWOOT_WEBHOOK_SECRET: 'fixture-webhook',
  }
  vi.stubGlobal('fetch', desk.fetcher)
  try {
    const before = desk.fetcher.mock.calls.length
    await flushChatwootInbound(env, db)
    expect(desk.fetcher.mock.calls).toHaveLength(before)
    expect((await getTicket(db, initial.id))?.state).toBe('closed')

    await db
      .prepare(
        'UPDATE support_chatwoot_links SET reconcile_after = 0 WHERE ticket_id = ?'
      )
      .bind(initial.id)
      .run()
    await flushChatwootInbound(env, db)
    expect((await getTicket(db, initial.id))?.state).toBe('open')
    expect(
      (await ticketMessages(db, initial.id)).map((entry) => entry.body)
    ).toContain('A later reply whose webhook was lost.')
    expect(
      (await ticketMessages(db, initial.id)).map((entry) => entry.body)
    ).not.toContain('Staff note')
    expect(await enqueueChatwootRecheck(db, scope)).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps pending webhook priority and only schedules known inboxes', async () => {
  const initial = await ticket()
  await linkChatwootTicket(db, ref, initial, 500)
  expect(await enqueueChatwootRecheck(db, scope)).toBe(false)
  await db.prepare('DELETE FROM support_chatwoot_inbound').run()
  expect(
    await enqueueChatwootRecheck(db, { ...scope, inboxIds: new Set([8]) })
  ).toBe(false)
  const candidates = await Promise.all([
    enqueueChatwootRecheck(db, scope),
    enqueueChatwootRecheck(db, scope),
  ])
  expect(candidates.filter(Boolean)).toHaveLength(1)
})

it('projects public messages, deduplicates replay, and reflects closure and reopening', async () => {
  const initial = await ticket()
  const other = await ticket('ctest2')
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  vi.stubGlobal('fetch', desk.fetcher)
  try {
    await worker.scheduled(
      { cron: CHATWOOT_INBOUND_CRON } as ScheduledController,
      {
        CHECKOUT_DB: fixture.d1,
        CHATWOOT_BRIDGE_URL: 'https://chatwoot.example',
        CHATWOOT_BRIDGE_API_TOKEN: 'fixture-token',
        CHATWOOT_BRIDGE_ACCOUNT_ID: '42',
        CHATWOOT_BRIDGE_INBOX_IDS: '7',
      } as Env
    )
  } finally {
    vi.unstubAllGlobals()
  }
  expect((await getTicket(db, initial.id))?.state).toBe('closed')
  expect((await ticketMessages(db, initial.id)).map((m) => m.body)).toEqual([
    'Customer asks for help.',
    'Staff replied.',
  ])
  expect((await ticketMessages(db, other.id)).map((m) => m.body)).toEqual([
    'Customer asks for help.',
  ])

  await enqueueChatwootConversation(db, ref)
  await processChatwootInbound(db, desk.reader)
  expect(await ticketMessages(db, initial.id)).toHaveLength(2)

  desk.setStatus('open', 1797089001)
  desk.setMessages([
    message(1, 'Now private.', true),
    message(3, 'Staff reopened the request.'),
  ])
  await enqueueChatwootConversation(db, ref)
  await processChatwootInbound(db, desk.reader)
  expect((await getTicket(db, initial.id))?.state).toBe('open')
  expect((await ticketMessages(db, initial.id)).map((m) => m.body)).toEqual([
    'Customer asks for help.',
    'Staff reopened the request.',
  ])

  desk.setStatus('resolved', 1797089000.25)
  desk.setMessages([message(1, 'Stale staff reply.')])
  await enqueueChatwootConversation(db, ref)
  await processChatwootInbound(db, desk.reader)
  expect((await getTicket(db, initial.id))?.state).toBe('open')
  expect((await ticketMessages(db, initial.id)).map((m) => m.body)).toEqual([
    'Customer asks for help.',
    'Staff reopened the request.',
  ])
})

it('recovers an accepted outbound reply without sending or importing it twice', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  desk.dropMessageReceipt()
  await linkChatwootTicket(db, ref, initial, 500)
  await expect(
    processChatwootDelivery(db, desk.reader, scope, 7, 100)
  ).rejects.toThrow('connection ended')

  // The webhook can arrive before the outbound processor has its receipt.
  await processChatwootInbound(db, desk.reader)
  expect((await ticketMessages(db, initial.id)).map((m) => m.body)).toEqual([
    'Customer asks for help.',
    'Staff replied.',
  ])
  expect(await processChatwootDelivery(db, desk.reader, scope, 7, 59_999)).toBe(
    'idle'
  )
  expect(await processChatwootDelivery(db, desk.reader, scope, 7, 60_100)).toBe(
    'delivered'
  )
  expect(
    await processChatwootDelivery(db, desk.reader, scope, 7, 120_200)
  ).toBe('idle')
  expect(
    desk.fetcher.mock.calls.filter(([, request]) => request?.method === 'POST')
  ).toHaveLength(1)
})

it('rejects a snapshot superseded by a webhook during pagination', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  desk.onMessageRead(() => enqueueChatwootConversation(db, ref))
  await processChatwootInbound(db, desk.reader)
  expect((await getTicket(db, initial.id))?.state).toBe('open')
  expect(await ticketMessages(db, initial.id)).toHaveLength(1)

  await processChatwootInbound(db, desk.reader)
  expect((await getTicket(db, initial.id))?.state).toBe('closed')
  expect(await ticketMessages(db, initial.id)).toHaveLength(2)
})

it.each(['inbound', 'delivery', 'status'])(
  'rejects a changed or unverified Platform contact during %s',
  async (flow) => {
    const initial = await ticket()
    const desk = chatwoot()
    const now = Date.now()
    await linkChatwootTicket(db, ref, initial, 500)
    if (flow === 'status') {
      await processChatwootDelivery(db, desk.reader, scope, ref.inboxId, now)
      await setState(
        db,
        initial.id,
        'waiting',
        { by: 'desk', name: 'Sam', kind: 'staff' },
        now,
        true
      )
    }
    desk.fetcher.mockClear()
    desk.setVerifiedIdentity(
      flow === 'status' ? fixtureIdentifier : 'arcforge-' + 'e'.repeat(64),
      flow !== 'status'
    )
    const processing =
      flow === 'inbound'
        ? processChatwootInbound(db, desk.reader)
        : flow === 'delivery'
          ? processChatwootDelivery(db, desk.reader, scope, ref.inboxId, now)
          : processChatwootStatus(db, desk.reader, scope, ref.inboxId, now)
    await expect(processing).resolves.toBe('held')
    expect(desk.fetcher).toHaveBeenCalledTimes(1)
    expect(desk.fetcher.mock.calls[0]?.[1]?.method).toBe('GET')
    desk.setMessages([message(3, 'Reply from the other contact')])
    desk.setVerifiedIdentity(fixtureIdentifier, true)
    await enqueueChatwootConversation(db, ref)
    await expect(processChatwootInbound(db, desk.reader)).resolves.toBe('held')
    expect(
      (await ticketMessages(db, initial.id)).map(({ body }) => body)
    ).toEqual(['Customer asks for help.'])
  }
)

it('holds a native conversation when the API inbox stops requiring identity verification', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  desk.setIdentityRequired(false)
  await expect(processChatwootInbound(db, desk.reader)).resolves.toBe('held')
  expect(
    desk.fetcher.mock.calls.some(([url]) => String(url).endsWith('/messages'))
  ).toBe(false)
  expect(
    await listChatwootRecovery(db, {
      ...scope,
      reader: desk.reader,
      platformInboxId: ref.inboxId,
      provision: undefined,
    })
  ).toEqual([
    expect.objectContaining({ kind: 'destination', ticketId: initial.id }),
  ])
})

it('keeps unmatched conversations pending and refuses mismatched accounts and contact changes', async () => {
  const initial = await ticket()
  const other = await ticket('ctest2')
  const desk = chatwoot()
  await enqueueChatwootConversation(db, ref)
  await expect(processChatwootInbound(db, desk.reader)).resolves.toBe(
    'unmatched'
  )
  expect(desk.fetcher).not.toHaveBeenCalled()

  await expect(
    linkChatwootTicket(db, ref, { ...initial, account: other.account }, 500)
  ).rejects.toThrow('cannot be linked')
  await linkChatwootTicket(db, ref, initial, 500)
  await expect(linkChatwootTicket(db, ref, other, 500)).rejects.toThrow(
    'cannot be linked'
  )
  desk.setContact(501)
  await expect(processChatwootInbound(db, desk.reader)).resolves.toBe('held')
  expect(desk.fetcher).toHaveBeenCalledTimes(1)
  expect((await ticketMessages(db, initial.id)).map((m) => m.body)).toEqual([
    'Customer asks for help.',
  ])
})

it('syncs a renamed Platform title once, with no message or change to other fields', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  await renameTicket(db, initial, 'Account access')
  async function sync(on: boolean) {
    await enqueueChatwootConversation(db, ref)
    return processChatwootInbound(db, desk.reader, 7, on)
  }
  await sync(false)
  expect(desk.attrs()).toEqual({ existing: 'keep' })
  await sync(true)
  expect(desk.attrs()).toEqual({
    existing: 'keep',
    arcforge_ticket_title: 'Account access',
  })
  await sync(true)
  const writes = desk.fetcher.mock.calls.filter(
    ([, init]) => init?.method === 'POST'
  )
  expect(writes).toHaveLength(1)
  expect(String(writes[0][0])).toMatch(
    /\/conversations\/113\/custom_attributes$/
  )
  desk.setContact(501)
  expect(await sync(true)).toBe('held')
})
it('skips stale title updates when a newer rename arrives during sync', async () => {
  const initial = await ticket()
  const desk = chatwoot()
  await linkChatwootTicket(db, ref, initial, 500)
  desk.onMessageRead(async () => {
    await renameTicket(db, initial, 'Newer')
  })
  await enqueueChatwootConversation(db, ref)
  await processChatwootInbound(db, desk.reader, 7, true)
  expect(desk.attrs()).toEqual({ existing: 'keep' })
})
