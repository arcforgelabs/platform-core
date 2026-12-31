import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { notifications } from '../account/delivery'
import {
  noticeStore,
  readPreference,
  savePreference,
} from '../account/notice-store'
import { supportNotices } from '../account/support-notices'
import { platformContactIdentifier } from '../chatwoot-api'
import { d1Data } from '../db'
import { handleApi, type Env } from '../index'
import { installation } from '../installation'
import type { AccountsDirectory, Role } from '../keycloak'
import { localSupport } from './local-support.fixture'

const OWNER = '11111111-1111-4111-8111-111111111111'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const USER = '33333333-3333-4333-8333-333333333333'
const USER2 = '44444444-4444-4444-8444-444444444444'
const STAFF = '55555555-5555-4555-8555-555555555555'
const OUTSIDER = '66666666-6666-4666-8666-666666666666'
const ORIGIN = 'https://platform.example'
const ACC = 'cqrs00'
const STAFF_ACC = 'cstaf0'

const records = [
  { name: 'cqrs00', account: ACC, label: 'Quarry', hostname: 'q.example' },
  { name: 'bqrs01', account: ACC, label: 'Ops', hostname: 'o.example' },
  { name: 'bzzz02', account: 'cothr0', label: 'Other', hostname: 'z.example' },
]

let mf: Miniflare
let db: D1Database

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'tickets-d1',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { CHECKOUT_DB: 'tickets' },
        },
      ],
    })
  )
  db = (await mf.getD1Database(
    'CHECKOUT_DB',
    'tickets-d1'
  )) as unknown as D1Database
  for (const file of [
    '0003_account_audit.sql',
    '0020_support_tickets.sql',
    '0031_chatwoot_ticket_links.sql',
  ]) {
    const sql = readFileSync(`worker/migrations/${file}`, 'utf8').replace(
      /--.*$/gm,
      ''
    )
    await db.batch(
      sql
        .split(';')
        .filter((s) => s.trim())
        .map((s) => db.prepare(s))
    )
  }
  const schema = [
    '0032_chatwoot_delivery.sql',
    '0039_chatwoot_link_destination.sql',
    '0053_support_draft.sql',
    '0049_account.sql',
    '0051_support_read_positions.sql',
    '0052_support_image.sql',
    '0054_support_closed_by.sql',
  ]
    .map((file) => readFileSync('worker/migrations/' + file, 'utf8'))
    .join('\n')
  const pg = db as unknown as {
    alterTestSchema?: (sql: string) => Promise<void>
  }
  if (!pg.alterTestSchema)
    await db.batch(
      schema
        .replace(/--.*$/gm, '')
        .split(';')
        .filter((q) => q.trim())
        .map((q) => db.prepare(q))
    )
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})
beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM account_audit'),
    db.prepare('DELETE FROM support_chatwoot_delivery'),
    db.prepare('DELETE FROM support_chatwoot_links'),
    db.prepare('DELETE FROM support_messages'),
    db.prepare('DELETE FROM support_tickets'),
  ])
})

const roles: Record<string, Role> = {
  [OWNER]: 'owner',
  [ADMIN]: 'admin',
  [USER]: 'member',
  [USER2]: 'member',
}
// USER2 is on the no-access list of box bqrs01.
const dir = {
  roleOf: async (account: string, uid: string) =>
    account === 'cxthr0' && uid === USER
      ? 'member'
      : account === ACC
        ? (roles[uid] ?? null)
        : account === STAFF_ACC && uid === STAFF
          ? 'owner'
          : null,
  inGroup: async (account: string, uid: string, group: string) =>
    account === ACC && uid === USER2 && group === 'boxes/bqrs01/blocked',
} as unknown as AccountsDirectory

const env = (): Env =>
  ({
    ASSETS: {} as Fetcher,
    CLAWS: {
      get: async () => JSON.stringify(records),
    } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: ORIGIN,
    CHECKOUT_DB: db,
    STAFF_ACCOUNT_ID: STAFF_ACC,
  }) as unknown as Env

async function call(
  uid: string,
  method: string,
  path: string,
  body?: unknown,
  overrides: Partial<Env> = {},
  fresh = false
): Promise<{ status: number; data: Wire }> {
  const text = body === undefined ? undefined : JSON.stringify(body)
  const res = await handleApi(
    new Request(`${ORIGIN}${path}`, {
      method,
      body: text,
      headers: text
        ? {
            origin: ORIGIN,
            'content-type': 'application/json',
            'content-length': String(text.length),
          }
        : { origin: ORIGIN },
    }),
    { ...env(), ...overrides },
    {
      verify: async () => ({
        email: `${uid.slice(0, 4)}@quarry.example`,
        name: uid.slice(0, 4),
        uid,
        orgs: [ACC],
        ...(fresh
          ? { amr: ['hwk'], authTime: Math.floor(Date.now() / 1000) }
          : {}),
      }),
      directory: dir,
    }
  )
  return { status: res.status, data: await res.json().catch(() => null) }
}

// The JSON the routes send, loosely: the test reads fields by name.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Wire = any

const base = `/api/accounts/${ACC}/tickets`

it('checks account and staff grants before looking up external support claims', async () => {
  expect(
    (
      await call(USER, 'POST', '/api/staff/tickets/issue-claim', {
        inboxId: 7,
        conversationId: 113,
      })
    ).status
  ).toBe(404)
  expect(
    (await call(OUTSIDER, 'POST', `${base}/claim`, { code: 'fixture' })).status
  ).toBe(404)
  expect(
    (
      await call(STAFF, 'POST', '/api/staff/tickets/issue-claim', {
        inboxId: 7,
        conversationId: 113,
      })
    ).data.error
  ).toBe('Support inbox is not connected.')
})

describe('support tickets, customer side', () => {
  it('saves one preference revision and claims one public reply across consumers', async () => {
    const system = d1Data(db).system()
    const scoped = await d1Data(db).forAccount(ACC)
    const pref = await readPreference(scoped, {
      accountId: ACC,
      recipientId: USER,
      channel: 'email',
      category: 'support.reply',
    })
    const first = await savePreference(scoped, { ...pref, enabled: true })
    expect(first).toBeTruthy()
    expect(await savePreference(scoped, pref)).toBeNull()
    const calls: string[] = []
    const q = notifications({
      enabled: true,
      directory: dir,
      store: noticeStore(system, ACC),
      preference: (d) => readPreference(system, d),
      audience: async () => ({ scope: null }),
      destination: async () => ({
        email: 'recipient@example.test',
        verified: true,
        bounced: false,
      }),
      send: async (n) => {
        calls.push(n.key)
        return 'sent'
      },
    })
    const d = {
      ...first!,
      eventId: 'public-reply',
      target: null,
      incidentId: null,
    }
    const [a, b] = await Promise.all([q.enqueue(d), q.enqueue(d)])
    expect(a).toBeTruthy()
    await Promise.all([q.dispatch(a!), q.dispatch(b!)])
    expect(calls).toEqual([a])
    expect(
      await savePreference(system, { ...first!, enabled: false })
    ).toBeTruthy()
    expect(await q.enqueue({ ...d, eventId: 'later' })).toBeNull()
  })
  it('delivers a public staff reply once and rechecks the box when sending', async () => {
    const system = d1Data(db).system()
    const pref = await readPreference(system, {
      accountId: ACC,
      recipientId: USER2,
      channel: 'inbox',
      category: 'support.reply',
    })
    await savePreference(system, { ...pref, enabled: true })
    const calls: unknown[] = []
    const lane = supportNotices({
      enabled: true,
      since: Date.now() - 1000,
      directory: dir,
      db: system,
      account: ACC,
      destination: async () => null,
      send: async (n) => {
        calls.push(n)
        return 'sent'
      },
    })
    const made = await call(USER2, 'POST', base, { body: 'Help' })
    const path = '/api/staff/tickets/' + made.data.ticket.id
    const post = async (body: string) =>
      expect(
        (await call(STAFF, 'POST', path + '/messages', { body })).status
      ).toBeLessThan(300)
    await post('Private details excluded')
    await Promise.all([lane.publish(), lane.publish()])
    await Promise.all([lane.drain(), lane.drain()])
    expect(calls).toHaveLength(1)
    expect(JSON.stringify(calls)).not.toContain('Private details')
    await post(
      `Helper asks to check channel connections on ${installation.diagnosticsBox} for 15 minutes to find missed replies. No messages or SSH access. Chat #111`
    )
    await lane.publish()
    expect(await lane.drain()).toBe(0)
    await post('Another reply')
    await lane.publish()
    expect(
      (await call(STAFF, 'PUT', path, { box: 'bqrs01' })).status
    ).toBeLessThan(300)
    expect(await lane.drain()).toBe(1)
    expect(calls).toHaveLength(1)
  })
  it('creates one request on concurrent sends and checks the original payload on retry', async () => {
    const data = {
      body: 'Something stopped',
      requestId: 'create-request-original',
    }
    const post = () => call(USER, 'POST', base, data)
    const [a, b] = await Promise.all([post(), post()])
    expect([a.status, b.status].sort()).toEqual([200, 201])
    expect(a.data.ticket.id).toBe(b.data.ticket.id)
    expect((await post()).data.ticket.title).toBe('Support request')
    expect(
      (await call(USER, 'POST', base, { ...data, title: 'Changed' })).status
    ).toBe(409)
    const list = await call(USER, 'GET', base)
    expect(list.data.creationKeys).toBe(true)
    expect(list.data.tickets).toHaveLength(1)
    expect((await call(USER2, 'POST', base, data)).data.ticket.id).not.toBe(
      a.data.ticket.id
    )
  })
  it('stores an initial image once and rejects a changed attachment on retry', async () => {
    const image =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
    const input = { body: '[Image]', requestId: 'create-request-image', image }
    expect(
      (await call(USER, 'POST', base, { ...input, image: 'bad' })).status
    ).toBe(400)
    const first = await call(USER, 'POST', base, input)
    expect(first.status).toBe(201)
    expect((await call(USER, 'POST', base, input)).status).toBe(200)
    expect(
      (
        await call(USER, 'POST', base, {
          body: input.body,
          requestId: input.requestId,
        })
      ).status
    ).toBe(409)
    const saved = await call(USER, 'GET', base + '/' + first.data.ticket.id)
    expect(saved.data.messages).toHaveLength(1)
    expect(saved.data.messages[0].hasImage).toBe(true)
  })
  it('persists a safe fallback when a customer supplies only a description', async () => {
    const made = await call(USER, 'POST', base, {
      body: 'Private text stays out of the title',
    })
    expect(made.status).toBe(201)
    const saved = await call(USER, 'GET', base + '/' + made.data.ticket.id)
    expect(saved.data.ticket.title).toBe('Support request')
    expect(saved.data.messages).toHaveLength(1)
  })
  it('replays the accepted reply without reopening the ticket or allowing changed input', async () => {
    const made = await call(USER, 'POST', base, { body: 'Hello' })
    const path = base + '/' + made.data.ticket.id
    const payload = { body: 'Follow up', requestId: 'same-message-key' }
    const send = () => call(USER, 'POST', path + '/messages', payload)
    const [first, second] = await Promise.all([send(), send()])
    expect(first.data.messageId).toBeTypeOf('number')
    expect(second.data.messageId).toBe(first.data.messageId)
    await call(USER, 'PUT', path, { state: 'closed' })
    expect((await send()).data.messageId).toBe(first.data.messageId)
    expect(
      (
        await call(USER, 'POST', path + '/messages', {
          ...payload,
          body: 'Changed',
        })
      ).status
    ).toBe(409)
    expect(
      (await call(USER2, 'POST', path + '/messages', payload)).status
    ).toBe(404)
    const read = await call(USER, 'GET', path)
    expect(read.data.ticket.state).toBe('closed')
    expect(read.data.messages).toHaveLength(2)
  })
  it('opens, lists, reads, answers and closes a ticket', async () => {
    const made = await call(USER, 'POST', base, {
      title: 'Agent stopped answering',
      body: 'Since 9 am it does not reply on WhatsApp.',
      box: 'cqrs00',
    })
    expect(made.status).toBe(201)
    const id = made.data.ticket.id as string
    expect(id).toMatch(/^s[0-9a-hjkmnp-tv-z]{9}$/)
    expect(made.data.ticket).toMatchObject({
      box: 'cqrs00',
      state: 'open',
      source: 'console',
    })

    // The Owner sees it; another User does not.
    const owner = await call(OWNER, 'GET', base)
    expect(owner.data.tickets.map((t: { id: string }) => t.id)).toEqual([id])
    expect((await call(USER2, 'GET', base)).data.tickets).toEqual([])
    expect((await call(USER2, 'GET', `${base}/${id}`)).status).toBe(404)

    // Staff answer: the ticket waits on the customer.
    expect(
      (
        await call(STAFF, 'POST', `/api/staff/tickets/${id}/messages`, {
          body: 'We restarted the WhatsApp link. Try now.',
        })
      ).status
    ).toBe(201)
    let read = await call(USER, 'GET', `${base}/${id}`)
    expect(read.data.ticket.state).toBe('waiting')
    expect(read.data.messages.map((m: { kind: string }) => m.kind)).toEqual([
      'customer',
      'staff',
    ])

    // The customer's reply hands it back to Arc Forge.
    await call(USER, 'POST', `${base}/${id}/messages`, {
      body: 'Works, thanks',
    })
    read = await call(USER, 'GET', `${base}/${id}`)
    expect(read.data.ticket.state).toBe('open')

    expect(
      (await call(USER, 'PUT', `${base}/${id}`, { state: 'closed' })).status
    ).toBe(200)
    expect(
      (await call(USER, 'PUT', `${base}/${id}`, { state: 'waiting' })).status
    ).toBe(400)
    read = await call(USER, 'GET', `${base}/${id}`)
    expect(read.data.ticket.state).toBe('closed')
    expect(
      (
        await call(USER, 'PUT', base + '/' + id, {
          state: 'open',
          expectedUpdated: 'stale',
        })
      ).status
    ).toBe(409)

    const audit = await db
      .prepare('SELECT action FROM account_audit ORDER BY id')
      .all<{ action: string }>()
    expect(audit.results.map((r) => r.action)).toEqual([
      'support.ticket',
      'support.staff.reply',
      'support.closed',
    ])
  })

  it('names who closed a ticket until it is reopened', async () => {
    const made = await call(USER2, 'POST', base, { title: 'x', body: 'y' })
    const id = made.data.ticket.id
    const path = `${base}/${id}`
    const staffPath = `/api/staff/tickets/${id}`
    const closedBy = async () =>
      (await call(USER2, 'GET', path)).data.ticket.closedBy
    expect(await closedBy()).toBeUndefined()

    await call(USER2, 'PUT', path, { state: 'closed' })
    expect(await closedBy()).toEqual({
      name: USER2.slice(0, 4),
      kind: 'customer',
      at: expect.any(String),
    })
    const listed = await call(USER2, 'GET', base)
    expect(listed.data.tickets[0].closedBy.kind).toBe('customer')
    await call(USER2, 'PUT', path, { state: 'open' })
    expect(await closedBy()).toBeUndefined()

    await call(STAFF, 'POST', staffPath + '/messages', {
      body: 'All fixed.',
      state: 'closed',
    })
    expect(await closedBy()).toMatchObject({
      name: STAFF.slice(0, 4),
      kind: 'staff',
    })
    // Closing it again keeps the first closer.
    await call(USER2, 'PUT', path, { state: 'closed' })
    expect(await closedBy()).toMatchObject({ kind: 'staff' })
    // A reply reopens it, and an old name must not return on a later close.
    await call(USER2, 'POST', path + '/messages', { body: 'Not yet.' })
    expect(await closedBy()).toBeUndefined()

    // USER2 is blocked from bqrs01, so its name stays hidden from them.
    await db
      .prepare(
        "UPDATE support_tickets SET state = 'closed', closed_by_uid = 'agent:bqrs01', closed_by_name = 'Ops', closed_by_kind = 'agent', closed_at = 1 WHERE id = ?"
      )
      .bind(id)
      .run()
    expect(await closedBy()).toEqual({
      name: 'OpenClaw',
      kind: 'agent',
      at: '1970-01-01T00:00:00.001Z',
    })
    expect((await call(OWNER, 'GET', path)).data.ticket.closedBy.name).toBe(
      'Ops'
    )
  })

  it('hides a blocked agent that closed a ticket when its creation is retried', async () => {
    const input = { body: 'Please help', requestId: 'create-request-closed' }
    const made = await call(USER2, 'POST', base, input)
    expect(made.status).toBe(201)
    await db
      .prepare(
        "UPDATE support_tickets SET state = 'closed', closed_by_uid = 'agent:bqrs01', closed_by_name = 'Ops', closed_by_kind = 'agent', closed_at = 1 WHERE id = ?"
      )
      .bind(made.data.ticket.id)
      .run()
    const retry = await call(USER2, 'POST', base, input)
    expect(retry.data.ticket.id).toBe(made.data.ticket.id)
    expect(retry.data.ticket.closedBy).toEqual({
      name: 'OpenClaw',
      kind: 'agent',
      at: '1970-01-01T00:00:00.001Z',
    })
  })

  it('hides a ticket about a box the person is blocked from', async () => {
    const made = await call(ADMIN, 'POST', base, {
      title: 'Ops box slow',
      body: 'It takes a minute to answer.',
      box: 'bqrs01',
    })
    expect(made.status).toBe(201)
    // USER2 is blocked from bqrs01, so cannot name it either.
    expect(
      (
        await call(USER2, 'POST', base, {
          title: 'x',
          body: 'y',
          box: 'bqrs01',
        })
      ).status
    ).toBe(400)
    expect((await call(OWNER, 'GET', base)).data.tickets).toHaveLength(1)
  })

  it('lets an Owner or Admin change the box a ticket is for, not a User', async () => {
    const made = await call(USER, 'POST', base, { title: 'x', body: 'y' })
    const id = made.data.ticket.id
    expect(made.data.ticket).toMatchObject({ box: null, originBox: null })
    expect(
      (await call(USER, 'PUT', `${base}/${id}`, { box: 'cqrs00' })).status
    ).toBe(403)
    expect(
      (await call(ADMIN, 'PUT', `${base}/${id}`, { box: 'bzzz02' })).status
    ).toBe(400)
    expect(
      (await call(ADMIN, 'PUT', `${base}/${id}`, { box: 'cqrs00' })).status
    ).toBe(200)
    const read = await call(USER, 'GET', `${base}/${id}`)
    expect(read.data.ticket).toMatchObject({ box: 'cqrs00', originBox: null })
    expect(
      (await call(STAFF, 'PUT', `/api/staff/tickets/${id}`, { box: null }))
        .status
    ).toBe(200)
    expect((await call(USER, 'GET', `${base}/${id}`)).data.ticket.box).toBe(
      null
    )
  })

  it('refuses bad input, other accounts and outsiders', async () => {
    expect(
      (await call(USER, 'POST', base, { title: '', body: 'y' })).status
    ).toBe(400)
    expect(
      (await call(USER, 'POST', base, { title: 'x', body: 'y', extra: 1 }))
        .status
    ).toBe(400)
    expect(
      (await call(USER, 'POST', base, { title: 'x', body: 'y', box: 'bzzz02' }))
        .status
    ).toBe(400)
    expect((await call(OUTSIDER, 'GET', base)).status).toBe(404)
    expect((await call(USER, 'GET', '/api/staff/tickets')).status).toBe(404)
  })
})

describe('support tickets, staff side', () => {
  it('lists every account by state and sets a state', async () => {
    const a = await call(USER, 'POST', base, { title: 'One', body: 'b' })
    await call(OWNER, 'POST', base, { title: 'Two', body: 'b' })
    const id = a.data.ticket.id
    expect(
      (
        await call(STAFF, 'PUT', `/api/staff/tickets/${id}`, {
          state: 'closed',
        })
      ).status
    ).toBe(200)
    const open = await call(STAFF, 'GET', '/api/staff/tickets?state=open')
    expect(open.data.tickets.map((t: { title: string }) => t.title)).toEqual([
      'Two',
    ])
    const all = await call(STAFF, 'GET', '/api/staff/tickets')
    expect(all.data.tickets).toHaveLength(2)
    expect(
      (await call(STAFF, 'PUT', `/api/staff/tickets/${id}`, { state: 'done' }))
        .status
    ).toBe(400)
  })
})
it('enrols only staff agents with step-up, scopes drafts to the opener and drops late suggestions', async () => {
  const agent = 'babc12'
  const admin = '/api/staff/high/support-agent'
  const scope = await platformContactIdentifier(
    ACC,
    JSON.stringify([USER, null])
  )
  let takeover = false
  const open = async (uid: string) =>
    (await call(uid, 'POST', base, { body: 'How do I pair?' })).data.ticket.id
  const first = await open(USER)
  const other = await open(USER2)
  const secondOrg = (
    await call(USER, 'POST', '/api/accounts/cxthr0/tickets', {
      body: 'How do I pair?',
    })
  ).data.ticket.id
  const tagged = (
    await call(USER, 'POST', base, { body: 'How do I pair?', box: 'bqrs01' })
  ).data.ticket.id
  const runtime = localSupport(
    STAFF_ACC,
    agent,
    new Map([[scope, 'Use the blue device.']]),
    async () => {
      if (takeover)
        expect(
          (
            await call(
              STAFF,
              'POST',
              '/api/staff/tickets/' + first + '/messages',
              { body: 'Taking over' }
            )
          ).status
        ).toBe(201)
    }
  )
  const bindings = {
    STEP_UP_AUD: 'step',
    SUPPORT_RUNTIME: runtime,
    CLAWS: {
      get: async () =>
        JSON.stringify([
          ...records,
          {
            name: agent,
            account: STAFF_ACC,
            label: 'Helper',
            hostname: 'help.example',
          },
        ]),
    } as unknown as KVNamespace,
  }
  const draft = (id: string, uid = STAFF, params = {}) =>
    call(uid, 'POST', '/api/staff/tickets/' + id + '/draft', params, bindings)
  expect((await call(STAFF, 'PUT', admin, { agent }, bindings)).status).toBe(
    403
  )
  expect(
    (await call(STAFF, 'PUT', admin, { agent: 'bqrs01' }, bindings, true))
      .status
  ).toBe(409)
  expect(
    (await call(STAFF, 'PUT', admin, { agent }, bindings, true)).status
  ).toBe(200)
  expect((await draft(first, USER)).status).toBe(404)
  expect(
    (
      await call(
        USER,
        'POST',
        '/api/staff/tickets/' + first + '/draft-note',
        {},
        bindings
      )
    ).status
  ).toBe(404)
  expect((await draft(other, STAFF, { scope })).status).toBe(400)
  expect((await draft(other)).status).toBe(409)
  expect((await draft(secondOrg)).status).toBe(409)
  expect((await draft(tagged)).status).toBe(409)
  expect((await draft(first)).data.draft).toBe('Use the blue device.')
  expect(
    (await call(USER, 'GET', base + '/' + first)).data.messages
  ).toHaveLength(1)
  takeover = true
  expect((await draft(first)).status).toBe(409)
  expect(
    (await call(STAFF, 'DELETE', admin, undefined, bindings, true)).status
  ).toBe(200)
  expect(await runtime.binding(STAFF_ACC)).toBeNull()
})

const liveInbox = process.env.ARC_CATO_CHECK === '1'
it.skipIf(!liveInbox && process.env.ARC_CATO_CHECK !== 'local')(
  liveInbox
    ? 'checks the live support inbox and drafts locally with Cato'
    : 'drafts locally with Cato without contacting Chatwoot',
  async () => {
    const { catoSupport, verifyCatoInbox } = await import('./cato.fixture')
    if (liveInbox)
      await verifyCatoInbox(process.env.CHATWOOT_BRIDGE_API_TOKEN ?? '')
    const agent = 'babc12'
    const scope = await platformContactIdentifier(
      ACC,
      JSON.stringify([USER, null])
    )
    const runtime = catoSupport(STAFF_ACC, agent, scope)
    const bindings = {
      STEP_UP_AUD: 'step',
      SUPPORT_RUNTIME: runtime,
      CLAWS: {
        get: async () =>
          JSON.stringify([
            {
              name: agent,
              account: STAFF_ACC,
              label: 'Cato',
              hostname: 'local.example',
            },
          ]),
      } as unknown as KVNamespace,
    }
    expect(
      (
        await call(
          STAFF,
          'PUT',
          '/api/staff/high/support-agent',
          { agent },
          bindings,
          true
        )
      ).status
    ).toBe(200)
    const id = (
      await call(USER, 'POST', base, { body: 'How do I pair a laptop?' })
    ).data.ticket.id
    const result = await call(
      STAFF,
      'POST',
      '/api/staff/tickets/' + id + '/draft',
      {},
      bindings
    )
    expect(result.status).toBe(200)
    expect(result.data.draft).toMatch(/pair/i)
    expect(result.data.draft).toMatch(/devices/i)
    expect(
      (await call(USER, 'GET', base + '/' + id)).data.messages
    ).toHaveLength(1)
  },
  125000
)

it.skipIf(process.env.ARC_SUPPORT_LAB !== '1')(
  'isolates Support Lab knowledge between users and customers',
  async () => {
    const { supportLab, question } = await import('./support-lab.fixture')
    const agent = 'blab01'
    const cases = [
      [ACC, USER],
      [ACC, USER2],
      ['cxthr0', USER],
    ]
    const notes = new Map<string, string>()
    for (const [account, user] of cases) {
      const scope = await platformContactIdentifier(
        account,
        JSON.stringify([user, null])
      )
      notes.set(
        scope,
        'LAB-' +
          String(
            (notes.size + 1) * 100000 +
              (crypto.getRandomValues(new Uint32Array(1))[0] % 100000)
          )
      )
    }
    expect(new Set(notes.values()).size).toBe(3)
    const lab = await supportLab(STAFF_ACC, agent, notes)
    try {
      const bindings = {
        STEP_UP_AUD: 'step',
        SUPPORT_RUNTIME: lab.runtime,
        CLAWS: {
          get: async () =>
            JSON.stringify([
              ...records,
              {
                name: agent,
                account: STAFF_ACC,
                label: 'Support Lab',
                hostname: 'lab.example',
              },
            ]),
        } as unknown as KVNamespace,
      }
      expect(
        (
          await call(
            STAFF,
            'PUT',
            '/api/staff/high/support-agent',
            { agent },
            bindings,
            true
          )
        ).status
      ).toBe(200)
      for (const [scope, code] of notes) {
        expect(await lab.retrieve(scope)).toEqual([code])
        expect(await lab.retrieve()).toEqual([])
      }
      expect(await lab.retrieve('unknown')).toEqual([])
      for (const [account, user] of cases) {
        const path = '/api/accounts/' + account + '/tickets'
        const id = (await call(user, 'POST', path, { body: question })).data
          .ticket.id
        const result = await call(
          STAFF,
          'POST',
          '/api/staff/tickets/' + id + '/draft',
          {},
          bindings
        )
        expect(result.status).toBe(200)
        expect(result.data.draft).toBe(
          notes.get(
            await platformContactIdentifier(
              account,
              JSON.stringify([user, null])
            )
          )
        )
        expect(
          (await call(user, 'GET', path + '/' + id)).data.messages
        ).toHaveLength(1)
      }
      expect(lab.sessions.size).toBe(3)
    } finally {
      await lab.close()
    }
  },
  390000
)

it('delivers a cited staff-only note once and stops on changed inputs or uncertain delivery', async () => {
  const agent = 'blab01',
    staffPath = '/api/staff/high/support-agent'
  const { supportLab, question } = await import('./support-lab.fixture')
  const lab =
    process.env.ARC_SUPPORT_LAB === '1'
      ? await supportLab(STAFF_ACC, agent, new Map())
      : null
  const code = 'Open Devices and select Pair. Enter LAB-765432.'
  const guidedDraft = vi.fn(
    async (_b: unknown, input: { question: string; guide: string }) =>
      input.guide
  )
  const runtime = lab?.runtime ?? {
    ...localSupport(STAFF_ACC, agent, new Map()),
    guidedDraft,
  }
  const bindings = {
    STEP_UP_AUD: 'step',
    SUPPORT_RUNTIME: runtime,
    CLAWS: {
      get: async () =>
        JSON.stringify([
          {
            name: agent,
            account: STAFF_ACC,
            label: 'Lab',
            hostname: 'lab.example',
          },
        ]),
    } as unknown as KVNamespace,
    CHATWOOT_BRIDGE_URL: 'https://desk.example',
    CHATWOOT_BRIDGE_ACCOUNT_ID: '42',
    CHATWOOT_BRIDGE_INBOX_IDS: '7',
    CHATWOOT_BRIDGE_PLATFORM_INBOX_ID: '7',
    CHATWOOT_WEBHOOK_SECRET: 'fixture',
    CHATWOOT_BRIDGE_API_TOKEN: 'fixture',
    CHATWOOT_BRIDGE_PLATFORM_IDENTITY_KEY: 'fixture',
    SUPPORT_DRAFT_PORTAL: 'help',
    SUPPORT_DRAFT_LOCALE: 'en',
  }
  const identifier = await platformContactIdentifier(ACC, USER)
  let contact = 34,
    newer = false,
    issue = false,
    withdraw = false,
    reads = 0
  const posts: Record<string, unknown>[] = []
  const msg = {
    id: 91,
    content_type: 'text',
    content: question,
    message_type: 0,
    private: false,
    created_at: 1797089000,
    inbox_id: 7,
    conversation_id: 113,
  }
  const fetchMock = async (url: URL, init: RequestInit) => {
    const path = url.pathname
    if (path.endsWith('/articles'))
      return Response.json({
        meta: { published_count: 1, current_page: '1' },
        payload: [
          {
            account_id: 42,
            id: 2,
            status: withdraw && ++reads === 2 ? 'draft' : 'published',
            updated_at: 123,
            title: 'Pairing code',
            content: code,
            slug: 'pair',
            locale: 'en',
          },
        ],
      })
    if (path.endsWith('/inboxes/7'))
      return Response.json({
        id: 7,
        channel_type: 'Channel::Api',
        hmac_mandatory: true,
      })
    if (path.endsWith('/conversations/113'))
      return Response.json({
        account_id: 42,
        id: 113,
        inbox_id: 7,
        status: 'open',
        updated_at: 1797089000,
        meta: {
          hmac_verified: true,
          channel: 'Channel::Api',
          sender: { id: contact, identifier },
        },
      })
    if (path.endsWith('/messages') && init.method === 'GET')
      return Response.json({
        payload: newer ? [msg, { ...msg, id: 92, message_type: 1 }] : [msg],
      })
    if (path.endsWith('/messages') && init.method === 'POST') {
      posts.push(JSON.parse(String(init.body)))
      if (issue) throw new Error('lost receipt')
      return Response.json({ ...msg, id: 95, private: true, message_type: 1 })
    }
    throw new Error('Unexpected request')
  }
  try {
    vi.stubGlobal('fetch', fetchMock)
    expect(
      (await call(STAFF, 'PUT', staffPath, { agent }, bindings, true)).status
    ).toBe(200)
    const id = (await call(USER, 'POST', base, { body: question })).data.ticket
      .id
    const route = '/api/staff/tickets/' + id + '/draft-note'
    const send = () => call(STAFF, 'POST', route, {}, bindings)
    await db
      .prepare(
        'INSERT INTO support_chatwoot_links(ticket_id,account_id,inbox_id,conversation_id,contact_id) VALUES(?,42,7,113,34)'
      )
      .bind(id)
      .run()
    await db
      .prepare(
        "INSERT INTO support_chatwoot_delivery(message_id,source_id,remote_message_id) SELECT id,'synthetic',91 FROM support_messages WHERE ticket_id=?"
      )
      .bind(id)
      .run()
    expect((await call(USER, 'POST', route, {}, bindings)).status).toBe(404)
    contact = 99
    expect((await send()).status).toBe(502)
    contact = 34
    newer = true
    expect((await send()).status).toBe(502)
    newer = false
    withdraw = true
    expect((await send()).status).toBe(409)
    withdraw = false
    expect(posts).toHaveLength(0)
    expect((await send()).data.privateNote).toBe(95)
    expect((await send()).status).toBe(409)
    expect(posts).toEqual([
      {
        private: true,
        content_type: 'text',
        message_type: 'outgoing',
        content: expect.stringMatching(
          /^Draft for staff review\n\n[\s\S]*LAB-765432[\s\S]*\n\nHelp Center: https:\/\/desk\.example\/hc\/help\/articles\/pair$/
        ),
      },
    ])
    expect(
      (await call(USER, 'GET', base + '/' + id)).data.messages
    ).toHaveLength(1)
    // Simulate a separate unattempted fixture for a lost receipt.
    await db
      .prepare(
        'UPDATE support_chatwoot_delivery SET draft_attempted_at=NULL,draft_note_id=NULL'
      )
      .run()
    issue = true
    expect((await send()).status).toBe(502)
    expect((await send()).status).toBe(409)
    expect(posts).toHaveLength(2)
  } finally {
    vi.unstubAllGlobals()
    await lab?.close()
  }
}, 370000)
