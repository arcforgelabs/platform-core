// PDF and text files on support replies (#2397), against a stand-in desk that
// answers as Chatwoot 4.20.1 does. No real scanner, desk or customer file.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { platformContactIdentifier } from '../chatwoot-api'
import { CHATWOOT_REVIEW_DELAY } from '../chatwoot-inbound'
import { flushChatwootInbound } from '../chatwoot-sync'
import { d1Data } from '../db'
import worker, { handleApi, type Env } from '../index'
import type { AccountsDirectory, Role } from '../keycloak'
import { FILE_MAX, FILE_POLICY, pruneFiles } from '../support-files'

const OWNER = '11111111-1111-4111-8111-111111111111'
const USER = '33333333-3333-4333-8333-333333333333'
const USER2 = '44444444-4444-4444-8444-444444444444'
const STAFF = '55555555-5555-4555-8555-555555555555'
const OUTSIDER = '66666666-6666-4666-8666-666666666666'
const ORIGIN = 'https://platform.example'
const ACC = 'cqrs00'
const base = `/api/accounts/${ACC}/tickets`
const PDF = '%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n'

// Only the outer handler uses these two. Other tests pass their own.
vi.mock(import('../access'), async (load) => ({
  ...(await load()),
  verifyAccess: async () => ({ email: '', name: 'pat', uid: STAFF, orgs: [] }),
}))
vi.mock(import('../keycloak'), async (load) => ({
  ...(await load()),
  directoryFrom: () => dir,
}))

let mf: Miniflare
let db: D1Database

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'files-d1',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { CHECKOUT_DB: 'files' },
        },
      ],
    })
  )
  db = (await mf.getD1Database(
    'CHECKOUT_DB',
    'files-d1'
  )) as unknown as D1Database
  // The Postgres project has made every table already.
  if ('alterTestSchema' in db) return
  const schema = [
    '0003_account_audit',
    '0020_support_tickets',
    '0030_chatwoot_inbound',
    '0031_chatwoot_ticket_links',
    '0032_chatwoot_delivery',
    '0033_chatwoot_provision',
    '0034_chatwoot_status',
    '0035_chatwoot_claims',
    '0036_support_message_order',
    '0037_chatwoot_reconciliation',
    '0038_chatwoot_claim_address',
    '0039_chatwoot_link_destination',
    '0040_chatwoot_webhook_receipts',
    '0041_support_request_channel',
    '0049_account',
    '0051_support_read_positions',
    '0052_support_image',
    '0053_support_draft',
    '0054_support_closed_by',
    '0055_support_files',
  ]
    .map((file) => readFileSync(`worker/migrations/${file}.sql`, 'utf8'))
    .join('\n')
    .replace(/--.*$/gm, '')
  await db.batch(
    schema
      .split(';')
      .filter((q) => q.trim())
      .map((q) => db.prepare(q))
  )
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})

let revoked = false
const roles: Record<string, Role> = {
  [OWNER]: 'owner',
  [USER]: 'member',
  [USER2]: 'member',
}
const dir = {
  roleOf: async (account: string, uid: string) =>
    account === ACC
      ? (roles[uid] ?? null)
      : account === 'cstaf0' && uid === STAFF
        ? 'owner'
        : null,
  inGroup: async (_a: string, uid: string, group: string) =>
    revoked && uid === USER && group === 'boxes/bqrs01/blocked',
} as unknown as AccountsDirectory

// The stand-in desk.
type Row = Record<string, unknown> & { id: number }
let desk: {
  rows: Row[]
  files: Map<number, Blob>
  posts: number
  mode: 'ok' | 'lost' | 'never' | 'refused' | 'wrong-size'
  link: 'ok' | 'expired' | 'offsite' | 'signin'
  signed: number
  authOnFiles: boolean
}
let identifier = ''

async function deskFetch(url: URL | string, init: RequestInit = {}) {
  const { pathname, searchParams, host } = new URL(url)
  if (host === 'elsewhere.example') throw new Error('left the desk')
  if (pathname.startsWith('/rails/active_storage/')) {
    if (new Headers(init.headers).has('authorization')) desk.authOnFiles = true
    if (pathname.includes('/redirect/')) {
      if (desk.link === 'offsite')
        return Response.redirect('https://elsewhere.example/a.pdf', 302)
      if (desk.link === 'signin')
        return Response.redirect('https://desk.example/cdn-cgi/access', 302)
      const id = pathname.split('/')[5]
      return Response.redirect(
        `https://desk.example/rails/active_storage/disk/${id}/${++desk.signed}/f`,
        302
      )
    }
    const [, , , , id, signed] = pathname.split('/')
    if (desk.link === 'expired' || Number(signed) !== desk.signed)
      return new Response('secret signed address', { status: 404 })
    const file = desk.files.get(Number(id))!
    return new Response(file.stream(), {
      headers: {
        'content-type': 'text/html',
        'content-length': String(file.size),
      },
    })
  }
  if (pathname.endsWith('/inboxes/7'))
    return Response.json({
      id: 7,
      channel_type: 'Channel::Api',
      hmac_mandatory: true,
    })
  if (pathname.endsWith('/conversations/113'))
    return Response.json({
      account_id: 42,
      id: 113,
      inbox_id: 7,
      status: 'open',
      updated_at: 1797089000 + desk.rows.length,
      meta: {
        hmac_verified: true,
        channel: 'Channel::Api',
        sender: { id: 34, identifier },
      },
    })
  if (pathname.endsWith('/messages') && init.method === 'POST') {
    desk.posts++
    if (desk.mode === 'refused') return new Response('no', { status: 422 })
    if (desk.mode === 'never') throw new Error('no answer')
    const form = init.body as FormData
    const file = form.get('attachments[]') as unknown as File
    const id = 900 + desk.rows.length
    desk.files.set(id, file)
    const row = {
      id,
      inbox_id: 7,
      conversation_id: 113,
      message_type: 0,
      content_type: 'text',
      content: form.get('content'),
      private: form.get('private') === 'true',
      source_id: form.get('source_id'),
      created_at: Date.now() / 1000,
      attachments: [
        {
          id: id + 5000,
          message_id: id,
          file_type: 'file',
          file_size: desk.mode === 'wrong-size' ? 1 : file.size,
          data_url: `https://public-desk.example/rails/active_storage/blobs/redirect/${id}/${file.name}`,
        },
      ],
    }
    desk.rows.push(row)
    if (desk.mode === 'lost') throw new Error('answer lost')
    return Response.json(row)
  }
  if (pathname.endsWith('/messages')) {
    const before = Number(searchParams.get('before') ?? 1e9)
    return Response.json({ payload: desk.rows.filter((r) => r.id < before) })
  }
  throw new Error('Unexpected request ' + pathname)
}

const clean = async (_url: string, init: RequestInit) =>
  Response.json({
    verdict: 'clean',
    engine: 'fixture 1',
    sha256: new Headers(init.headers).get('x-content-sha256'),
  })
const scanner = vi.fn(clean)

const env = (over: Record<string, unknown> = {}) =>
  ({
    ASSETS: {},
    CLAWS: {
      get: async () =>
        JSON.stringify([
          { name: 'bqrs01', account: ACC, label: 'Ops', hostname: 'o.example' },
        ]),
    },
    CONSOLE_ORIGIN: ORIGIN,
    CHECKOUT_DB: db,
    STAFF_ACCOUNT_ID: 'cstaf0',
    CHATWOOT_BRIDGE_URL: 'https://desk.example',
    CHATWOOT_BRIDGE_ACCOUNT_ID: '42',
    CHATWOOT_BRIDGE_INBOX_IDS: '7',
    CHATWOOT_BRIDGE_PLATFORM_INBOX_ID: '7',
    CHATWOOT_WEBHOOK_SECRET: 'fixture',
    CHATWOOT_BRIDGE_API_TOKEN: 'fixture',
    SUPPORT_FILES: 'true',
    SUPPORT_FILE_SCANNER: { fetch: scanner },
    ...over,
  }) as unknown as Env

function ask(uid: string, request: Request, over = {}) {
  return handleApi(request, env(over), {
    verify: async () => ({ email: '', name: 'pat', uid, orgs: [ACC] }),
    directory: dir,
  })
}
const get = (uid: string, path: string, over = {}) =>
  ask(uid, new Request(ORIGIN + path, { headers: { origin: ORIGIN } }), over)

type Upload = {
  uid?: string
  name?: string
  type?: string
  data?: string | Uint8Array<ArrayBuffer>
  body?: string
  requestId?: string
  headers?: Record<string, string>
  over?: Record<string, unknown>
}
const KEY = 'request-0000000001'
async function upload(id: string, u: Upload = {}) {
  const form = new FormData()
  form.set('body', u.body ?? 'See the file')
  form.set('requestId', u.requestId ?? KEY)
  form.set(
    'file',
    new File([u.data ?? PDF], u.name ?? 'report.pdf', {
      type: u.type ?? 'application/pdf',
    })
  )
  const packed = new Response(form)
  const bytes = await packed.arrayBuffer()
  const response = await ask(
    u.uid ?? USER,
    new Request(`${ORIGIN}${base}/${id}/files`, {
      method: 'POST',
      body: bytes,
      headers: {
        origin: ORIGIN,
        'content-type': packed.headers.get('content-type')!,
        'content-length': String(bytes.byteLength),
        'x-arcforge-upload': '1',
        ...u.headers,
      },
    }),
    u.over
  )
  return {
    status: response.status,
    data: (await response.json()) as { messageId?: number; error?: string },
  }
}

async function ticket(box: string | null = 'bqrs01', linked = true) {
  const response = await ask(
    USER,
    new Request(ORIGIN + base, {
      method: 'POST',
      body: JSON.stringify({ title: 'Help', body: 'Hello', box }),
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
    })
  )
  const { id } = ((await response.json()) as { ticket: { id: string } }).ticket
  if (linked)
    await db
      .prepare(
        'INSERT INTO support_chatwoot_links(ticket_id,account_id,inbox_id,conversation_id,contact_id) VALUES(?,42,7,113,34)'
      )
      .bind(id)
      .run()
  return id
}
type Thread = {
  fileMax?: number
  messages: {
    id: number
    body: string
    file?: { id: string; name: string; size: number }
  }[]
}
const thread = async (id: string, uid = USER, over = {}) =>
  (await (await get(uid, `${base}/${id}`, over)).json()) as Thread
const withFile = async (id: string) =>
  (await thread(id)).messages.filter((m) => m.file)

beforeEach(async () => {
  for (const table of [
    'support_files',
    'support_read_positions',
    'support_chatwoot_delivery',
    'support_chatwoot_inbound',
    'support_chatwoot_links',
    'support_messages',
    'support_tickets',
  ])
    await db.prepare(`DELETE FROM ${table}`).run()
  identifier = await platformContactIdentifier(ACC, USER)
  desk = {
    rows: [],
    files: new Map(),
    posts: 0,
    mode: 'ok',
    link: 'ok',
    signed: 0,
    authOnFiles: false,
  }
  revoked = false
  scanner.mockReset().mockImplementation(clean)
  vi.stubGlobal('fetch', deskFetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('support files', () => {
  it('is absent unless it is switched on, has a scanner and a linked request', async () => {
    const id = await ticket()
    for (const over of [
      { SUPPORT_FILES: undefined },
      { SUPPORT_FILES: 'false' },
      { SUPPORT_FILE_SCANNER: undefined },
      { CHATWOOT_BRIDGE_URL: undefined },
    ]) {
      expect((await thread(id, USER, over)).fileMax).toBeUndefined()
      expect([404, 415]).toContain((await upload(id, { over })).status)
    }
    expect((await thread(id)).fileMax).toBe(FILE_MAX)
    const unlinked = await ticket(null, false)
    expect((await thread(unlinked)).fileMax).toBeUndefined()
    expect((await upload(unlinked)).status).toBe(404)
    // A claimed email request would get a private note.
    await db
      .prepare("UPDATE support_chatwoot_links SET destination_proof = 'x'")
      .run()
    expect((await thread(id)).fileMax).toBeUndefined()
    expect((await upload(id)).status).toBe(404)
    expect(desk.posts).toBe(0)
    expect(scanner).not.toHaveBeenCalled()
  })

  it('scans, stores in the desk and returns the file as a forced download', async () => {
    const id = await ticket()
    const sent = await upload(id, { name: 'März "a"\u202e.pdf' })
    expect(sent.status).toBe(201)
    // The scanner learns nothing about the customer or the name.
    const scan = scanner.mock.calls[0][1]
    expect(Object.keys(scan.headers as object)).toEqual([
      'content-type',
      'x-content-sha256',
    ])
    const [message] = await withFile(id)
    expect(message).toMatchObject({
      id: sent.data.messageId,
      body: 'See the file',
      file: { name: 'März _a__.pdf', size: PDF.length },
    })
    const path = `/files/${message.file!.id}`
    for (const [uid, root] of [
      [USER, base],
      [OWNER, base],
      [STAFF, '/api/staff/tickets'],
    ]) {
      const response = await get(uid, `${root}/${id}${path}`)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(PDF)
      expect(Object.fromEntries(response.headers)).toMatchObject({
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="M_rz _a__.pdf"; filename*=UTF-8''M%C3%A4rz%20_a__.pdf`,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, no-store',
      })
    }
    expect(desk.authOnFiles).toBe(false)
    // Neither the bytes nor a desk address is in the console database.
    const row = await db.prepare('SELECT * FROM support_files').first()
    expect(JSON.stringify(row)).not.toMatch(/%PDF|https?:|active_storage/)
    // Switched off again: no download.
    expect(
      (await get(USER, `${base}/${id}${path}`, { SUPPORT_FILES: '' })).status
    ).toBe(404)
  })

  it.each<[string, Upload]>([
    ['HTML named PDF', { data: '<script>1</script>' }],
    ['a PDF with a prefix', { data: 'x' + PDF }],
    ['a cut PDF', { data: '%PDF-1.7 half' }],
    ['a locked PDF', { data: PDF.replace('<<>>\n%%', '/Encrypt 5 0 R\n%%') }],
    ['a wrong declared type', { type: 'text/html' }],
    ['a PDF named text', { name: 'a.txt', type: 'text/plain' }],
    ['binary text', { name: 'a.txt', type: 'text/plain', data: 'a\0b' }],
    [
      'text that is not UTF-8',
      { name: 'a.txt', type: 'text/plain', data: new Uint8Array([255, 254]) },
    ],
    ['a program', { name: 'a.exe', type: 'text/plain', data: 'MZ' }],
    ['an empty file', { name: 'a.txt', type: 'text/plain', data: '' }],
    [
      'a file over the limit',
      {
        name: 'a.txt',
        type: 'text/plain',
        data: 'a'.repeat(FILE_MAX + 1),
      },
    ],
  ])('refuses %s before a scan or a send', async (_name, file) => {
    const id = await ticket()
    expect((await upload(id, file)).status).toBe(400)
    expect(scanner).not.toHaveBeenCalled()
    expect(desk.posts).toBe(0)
    expect(await withFile(id)).toEqual([])
  })

  it('takes a text file at the limit and a log with no declared type', async () => {
    const id = await ticket()
    const largest = 'a'.repeat(FILE_MAX)
    expect(
      (await upload(id, { name: 'a.txt', type: 'text/plain', data: largest }))
        .status
    ).toBe(201)
    expect(
      (
        await upload(id, {
          name: 'b.log',
          type: '',
          data: 'line é\r\n',
          requestId: KEY + 'b',
        })
      ).status
    ).toBe(201)
    expect(await withFile(id)).toHaveLength(2)
  })

  it('refuses a cross-site form and an oversized request at the door', async () => {
    const id = await ticket()
    for (const [headers, status] of [
      [{ 'x-arcforge-upload': '' }, 415],
      [{ origin: 'https://evil.example' }, 403],
      [{ 'content-length': String(FILE_MAX * 2) }, 413],
      [{ 'content-length': '' }, 413],
    ] as const)
      expect((await upload(id, { headers })).status).toBe(status)
    expect(scanner).not.toHaveBeenCalled()
  })

  it('sends nothing unless the scan of these bytes is clean', async () => {
    const id = await ticket()
    const answer = (value: object, status = 200) =>
      scanner.mockImplementationOnce(async (_u, init) =>
        Response.json(
          {
            engine: 'e',
            sha256: new Headers(init.headers).get('x-content-sha256'),
            ...value,
          },
          { status }
        )
      )
    const expected: [number, () => unknown][] = [
      [400, () => answer({ verdict: 'infected' })],
      [400, () => answer({ verdict: 'unscannable' })],
      [503, () => answer({ verdict: 'clean', sha256: 'other' })],
      [503, () => answer({ verdict: 'fine' })],
      [503, () => answer({ verdict: 'clean' }, 500)],
      [503, () => scanner.mockRejectedValueOnce(new Error('timeout'))],
    ]
    for (const [status, set] of expected) {
      set()
      expect((await upload(id)).status).toBe(status)
    }
    expect(desk.posts).toBe(0)
    expect(
      await db.prepare('SELECT COUNT(*) AS n FROM support_files').first()
    ).toEqual({ n: 0 })
    // The same request can go on when the scanner is back.
    expect((await upload(id)).status).toBe(201)
  })

  it('keeps one reply for repeated and overlapping sends, and refuses changed input', async () => {
    const id = await ticket()
    const both = await Promise.all([upload(id), upload(id)])
    expect(both.map((r) => r.status).sort()).toEqual(
      expect.arrayContaining([201])
    )
    const again = await upload(id)
    expect(again.status).toBe(201)
    expect(desk.posts).toBe(1)
    const files = await withFile(id)
    expect(files.map((m) => m.id)).toEqual([again.data.messageId])
    for (const changed of [
      { body: 'Other text' },
      { name: 'other.pdf' },
      { data: PDF + ' ' },
    ])
      expect((await upload(id, changed)).status).toBe(409)
    expect(desk.posts).toBe(1)
  })

  it('claims no success for a lost answer, then finds the file on retry', async () => {
    const id = await ticket()
    desk.mode = 'lost'
    expect((await upload(id)).status).toBe(503)
    expect(await withFile(id)).toEqual([])
    desk.mode = 'ok'
    expect((await upload(id)).status).toBe(201)
    expect(desk.posts).toBe(1)
    expect(scanner).toHaveBeenCalledTimes(1)
    expect(await withFile(id)).toHaveLength(1)
  })

  // One staff reply or close at a later time, through the staff routes.
  const staff = async (
    id: string,
    method: string,
    path: string,
    body: object
  ) =>
    expect(
      (
        await ask(
          STAFF,
          new Request(`${ORIGIN}/api/staff/tickets/${id}${path}`, {
            method,
            body: JSON.stringify(body),
            headers: { origin: ORIGIN, 'content-type': 'application/json' },
          })
        )
      ).status
    ).toBeLessThan(300)
  const saved = (id: string) =>
    db
      .prepare(
        'SELECT state, closed_by_uid AS closer FROM support_tickets WHERE id = ?'
      )
      .bind(id)
      .first()
  const bodies = async (id: string) =>
    (await thread(id)).messages.map((m) => m.body)

  it('puts a file found on retry before a later staff reply, and keeps their status', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const id = await ticket()
    vi.setSystemTime(Date.now() + 1000)
    desk.mode = 'lost'
    expect((await upload(id)).status).toBe(503)
    vi.setSystemTime(Date.now() + 60_000)
    await staff(id, 'POST', '/messages', { body: 'Answer', state: 'waiting' })
    vi.setSystemTime(Date.now() + 60_000)
    desk.mode = 'ok'
    expect((await upload(id)).status).toBe(201)
    expect(await bodies(id)).toEqual(['Hello', 'See the file', 'Answer'])
    expect(await saved(id)).toMatchObject({ state: 'waiting' })
  })

  it('does not reopen a request that was closed after the first send', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const id = await ticket()
    desk.mode = 'lost'
    expect((await upload(id)).status).toBe(503)
    vi.setSystemTime(Date.now() + 60_000)
    await staff(id, 'PUT', '', { state: 'closed' })
    desk.mode = 'ok'
    expect((await upload(id)).status).toBe(201)
    expect(await saved(id)).toEqual({ state: 'closed', closer: STAFF })
    // A new reply does reopen it.
    vi.setSystemTime(Date.now() + 60_000)
    expect((await upload(id, { requestId: KEY + 'n' })).status).toBe(201)
    expect(await saved(id)).toEqual({ state: 'open', closer: null })
  })

  it('dates a file from its send, after a staff reply made during the scan', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const id = await ticket()
    scanner.mockImplementationOnce(async (url, init) => {
      vi.setSystemTime(Date.now() + 20_000)
      await staff(id, 'POST', '/messages', { body: 'Answer', state: 'waiting' })
      vi.setSystemTime(Date.now() + 20_000)
      return clean(url, init)
    })
    expect((await upload(id)).status).toBe(201)
    expect(await bodies(id)).toEqual(['Hello', 'Answer', 'See the file'])
    expect(await saved(id)).toMatchObject({ state: 'open' })
  })

  it('counts a line break in the reply as one character', async () => {
    const id = await ticket()
    const body = 'a\n'.repeat(1999) + 'ab'
    expect(body).toHaveLength(4000)
    expect((await upload(id, { body })).status).toBe(201)
    expect((await bodies(id)).at(-1)).toBe(body)
  })

  it('keeps the sandbox policy of a file through the outer handler', async () => {
    const id = await ticket()
    await upload(id)
    const [{ file }] = await withFile(id)
    const at = (path: string) =>
      worker.fetch(
        new Request(`${ORIGIN}/api/staff/tickets/${id}${path}`),
        env()
      )
    const response = await at(`/files/${file!.id}`)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(PDF)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-security-policy': FILE_POLICY,
      'content-disposition': expect.stringMatching(/^attachment;/),
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    })
    const page = await at('')
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toContain(
      "script-src 'self'"
    )
  })

  it('sends again only when the first send is old and absent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const id = await ticket()
    desk.mode = 'never'
    expect((await upload(id)).status).toBe(503)
    desk.mode = 'ok'
    expect((await upload(id)).status).toBe(503)
    expect(desk.posts).toBe(1)
    vi.setSystemTime(Date.now() + CHATWOOT_REVIEW_DELAY + 1)
    expect((await upload(id)).status).toBe(201)
    expect(desk.posts).toBe(2)
    expect(desk.rows).toHaveLength(1)
  })

  it('may retry at once after a refusal, and trusts no wrong receipt', async () => {
    const id = await ticket()
    desk.mode = 'refused'
    expect((await upload(id)).status).toBe(503)
    desk.mode = 'ok'
    expect((await upload(id)).status).toBe(201)
    desk.mode = 'wrong-size'
    expect((await upload(id, { requestId: KEY + 'x' })).status).toBe(503)
    expect(await withFile(id)).toHaveLength(1)
  })

  it('replaces a copy that a desk notice imported first, and later notices add none', async () => {
    const id = await ticket()
    desk.mode = 'lost'
    await upload(id)
    desk.mode = 'ok'
    const sync = async () => {
      await db
        .prepare(
          `INSERT INTO support_chatwoot_inbound (account_id, inbox_id, conversation_id, revision, available_at)
           VALUES (42, 7, 113, ?, 0) ON CONFLICT (account_id, inbox_id, conversation_id)
           DO UPDATE SET revision = excluded.revision, available_at = 0`
        )
        .bind(crypto.randomUUID())
        .run()
      await flushChatwootInbound(env(), d1Data(db).system()).catch(() => null)
    }
    await sync()
    const texts = async () =>
      (await thread(id)).messages.filter((m) => m.body === 'See the file')
    expect(await texts()).toMatchObject([{ body: 'See the file' }])
    expect(await withFile(id)).toEqual([])
    expect((await upload(id)).status).toBe(201)
    await sync()
    expect(await texts()).toHaveLength(1)
    expect(await withFile(id)).toHaveLength(1)
    expect(desk.rows.filter((r) => r.content === 'See the file')).toHaveLength(
      1
    )
  })

  it('refuses other people, revoked access and forged IDs on every download', async () => {
    const id = await ticket()
    await upload(id)
    const [{ file }] = await withFile(id)
    const path = `${base}/${id}/files/${file!.id}`
    expect((await get(USER, path)).status).toBe(200)
    // Another member of the same account, and a person outside it.
    for (const uid of [USER2, OUTSIDER]) {
      expect((await get(uid, path)).status).toBe(404)
      expect((await upload(id, { uid })).status).toBe(404)
    }
    expect(
      (await get(USER, `/api/staff/tickets/${id}/files/${file!.id}`)).status
    ).not.toBe(200)
    expect(
      (await get(USER, `${base}/${id}/files/${crypto.randomUUID()}`)).status
    ).toBe(404)
    // A real ID on another ticket that the same person can read.
    const other = await ticket(null, false)
    expect((await get(USER, `${base}/${other}/files/${file!.id}`)).status).toBe(
      404
    )
    revoked = true
    expect((await get(USER, path)).status).toBe(404)
    expect((await upload(id, { requestId: KEY + 'z' })).status).toBe(404)
    revoked = false
    expect((await get(USER, path)).status).toBe(200)
  })

  it('serves no private, deleted or moved message', async () => {
    const id = await ticket()
    await upload(id)
    const [{ file }] = await withFile(id)
    const path = `${base}/${id}/files/${file!.id}`
    const [row] = desk.rows
    for (const change of [
      { private: true },
      { content_attributes: { deleted: true } },
      { source_id: null },
      { attachments: [] },
      { attachments: [row.attachments, row.attachments].flat() },
    ]) {
      desk.rows = [{ ...row, ...change }]
      expect((await get(USER, path)).status).toBe(404)
    }
    desk.rows = [{ ...row, id: 899 }]
    expect((await get(USER, path)).status).toBe(404)
    desk.rows = [row]
    await db
      .prepare('UPDATE support_chatwoot_links SET destination_blocked = 1')
      .run()
    expect((await get(USER, path)).status).toBe(404)
  })

  it('asks for a new signed link each time and leaks none that fail', async () => {
    const id = await ticket()
    await upload(id)
    const [{ file }] = await withFile(id)
    const path = `${base}/${id}/files/${file!.id}`
    for (const link of ['expired', 'offsite', 'signin'] as const) {
      desk.link = link
      const response = await get(USER, path)
      expect(response.status).toBe(503)
      expect(response.headers.get('location')).toBeNull()
      expect(await response.text()).not.toMatch(/https?:|secret|signed/)
    }
    desk.link = 'ok'
    expect((await get(USER, path)).status).toBe(200)
    expect((await get(USER, path)).status).toBe(200)
    expect(desk.signed).toBeGreaterThanOrEqual(3)
  })

  it('removes the details of an abandoned upload after a day', async () => {
    const id = await ticket()
    await upload(id)
    desk.mode = 'never'
    await upload(id, { requestId: KEY + 'y' })
    const count = async () =>
      (await db
        .prepare('SELECT COUNT(*) AS n FROM support_files')
        .first<{ n: number }>())!.n
    const system = d1Data(db).system()
    await pruneFiles(system)
    expect(await count()).toBe(2)
    await pruneFiles(system, Date.now() + 25 * 60 * 60_000)
    expect(await count()).toBe(1)
    expect(await withFile(id)).toHaveLength(1)
  })
})
