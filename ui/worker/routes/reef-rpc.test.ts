import { vi, afterEach, beforeEach, expect, it } from 'vitest'
import { platformContactIdentifier } from '../chatwoot-api'
import { handleApi, type Env } from '../index'
import { installation } from '../installation'
import type { AccountsDirectory } from '../keycloak'
import { migratedD1 } from '../pg/d1-migrated'
import { handleRunner } from '../runner'
import { runnerReef } from './reef-rpc'

let store: Awaited<ReturnType<typeof migratedD1>>
beforeEach(async () => {
  store = await migratedD1('reef')
}, 60000)
afterEach(async () => {
  await store?.dispose()
})
const owner = '11111111-1111-4111-8111-111111111111'
const staff = '22222222-2222-4222-8222-222222222222'
const origin = 'https://console.example'
const customer = `/api/claws/${installation.diagnosticsBox}/diagnostics`
const desk = '/api/staff/reef-diagnostics'
let member = true
let group = 'staff/support'
const dir = {
  roleOf: async (a: string, u: string) =>
    a === installation.diagnosticsBox && u === owner
      ? 'owner'
      : a === 'c11111' && u === staff
        ? 'member'
        : null,
  verifiedMemberInAnyGroup: async (a: string, u: string, paths: string[]) =>
    member && a === 'c11111' && u === staff && paths.includes(group),
} as unknown as AccountsDirectory
const env = (
  name = installation.diagnosticsBox,
  account = installation.diagnosticsBox
) =>
  ({
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: origin,
    RUNNER_ACCESS_AUD: 'runner',
    RUNNER_CLIENT_ID: 'runner.access',
    STAFF_ACCOUNT_ID: 'c11111',
    REEF_DIAGNOSTICS: installation.diagnosticsBox,
    CHECKOUT_DB: store.d1,
    CLAWS: {
      get: async () =>
        JSON.stringify([{ name, account, hostname: 'reef.example' }]),
    },
  }) as unknown as Env
function req(path: string, method: string, payload?: unknown) {
  const body = JSON.stringify(payload)
  return new Request(origin + path, {
    method,
    body,
    headers: {
      origin,
      'content-type': 'application/json',
      'content-length': String(body?.length ?? 0),
    },
  })
}
function api(
  uid: string,
  path: string,
  method = 'GET',
  payload?: unknown,
  e = env()
) {
  return handleApi(req(path, method, payload), e, {
    verify: async () => ({
      uid,
      email: 'staff@example.test',
      name: 'Test',
      orgs: [],
    }),
    directory: dir,
  })
}
function runner(op: string, job?: unknown, value?: unknown, e = env()) {
  const r = req('/api/runner/reef-diagnostics', 'POST', { op, job, value })
  return handleRunner(r, e, {
    verify: async () => {},
    reef: (db) => runnerReef(r, db, e.CLAWS, dir, e.STAFF_ACCOUNT_ID),
  })
}
it.each(['staff/support', 'owners'])(
  'requires a grant and live Staff membership in %s, then consumes the exact request once',
  async (path) => {
    group = path
    expect(
      (
        await api(owner, customer, 'GET', undefined, {
          ...env(),
          REEF_DIAGNOSTICS: undefined,
        })
      ).status
    ).toBe(404)
    expect((await api(staff, customer, 'PUT', { version: null })).ok).toBe(
      false
    )
    expect((await api(owner, desk)).ok).toBe(false)
    expect((await api(staff, desk, 'POST', { version: null })).ok).toBe(false)
    expect((await api(owner, customer, 'PUT', { version: null })).status).toBe(
      200
    )
    const { version } = (await (await api(owner, customer)).json()) as {
      version: string
    }
    expect(
      (await api(staff, desk, 'POST', { version, method: 'config.get' })).ok
    ).toBe(false)
    group = 'admins'
    expect((await api(staff, desk, 'POST', { version })).status).toBe(404)
    group = path
    expect((await api(staff, desk, 'POST', { version })).status).toBe(200)
    const { job } = (await (await runner('next')).json()) as {
      job: Record<string, unknown>
    }
    expect(job.box).toBe(installation.diagnosticsBox)
    expect((await runner('claim', { ...job, box: 'c22222' })).ok).toBe(false)
    expect(await (await runner('claim', job)).json()).toEqual({ claimed: true })
    expect(await (await runner('claim', job)).json()).toEqual({
      claimed: false,
    })
    expect((await runner('current', job)).ok).toBe(true)
    member = false
    expect((await runner('current', job)).ok).toBe(false)
    expect((await api(staff, desk)).ok).toBe(false)
    member = true
    const result = {
      state: path === 'owners' ? 'none_enabled' : 'connected',
      checkedAt: Date.now(),
    }
    expect((await runner('finish', job, result)).ok).toBe(false)
    expect((await runner('record', job, 'checked')).ok).toBe(true)
    expect(
      (await runner('finish', job, { ...result, raw: 'private' })).ok
    ).toBe(false)
    expect(
      (await runner('finish', job, { ...result, state: 'private' })).ok
    ).toBe(false)
    expect((await runner('finish', job, result)).ok).toBe(true)
    expect((await runner('finish', job, result)).ok).toBe(false)
    expect(await (await api(staff, desk)).json()).toMatchObject({ job: result })
    expect((await api(owner, customer, 'DELETE', { version })).ok).toBe(true)
    expect((await runner('current', job)).ok).toBe(false)
    expect((await api(staff, desk, 'POST', { version })).ok).toBe(false)
    expect(await (await api(staff, desk)).json()).toMatchObject({
      job: null,
      until: null,
    })
  }
)

it('accepts the current linked Chatwoot request only on a customer click', async () => {
  const at = Math.floor(Date.now() / 1000) - 5
  const body = `Pat asks to check channel connections on ${installation.diagnosticsBox} for 15 minutes to find missed replies. No messages or SSH access. Chat #19`
  const e = {
    ...env(),
    CHATWOOT_BRIDGE_ACCOUNT_ID: '3',
    CHATWOOT_BRIDGE_INBOX_IDS: '7',
    CHATWOOT_BRIDGE_PLATFORM_INBOX_ID: '7',
    CHATWOOT_BRIDGE_URL: 'https://desk.example',
    CHATWOOT_BRIDGE_API_TOKEN: 'fixture',
    CHATWOOT_WEBHOOK_SECRET: 'fixture',
    CHATWOOT_BRIDGE_PLATFORM_IDENTITY_KEY: 'fixture',
  }
  const db = store.d1
  await db
    .prepare(
      `INSERT INTO support_tickets(id,account_id,box_id,title,opened_by,opened_name,source,created_at,updated_at) VALUES('s111111111','${installation.diagnosticsBox}','${installation.diagnosticsBox}','Help',?,'Owner','console',?,?)`
    )
    .bind(owner, at * 1000, at * 1000)
    .run()
  await db
    .prepare(
      "INSERT INTO support_chatwoot_links(ticket_id,account_id,inbox_id,conversation_id,contact_id) VALUES('s111111111',3,7,19,23)"
    )
    .run()
  await db
    .prepare(
      "INSERT INTO support_messages(id,ticket_id,author_uid,author_name,author_kind,body,at,chatwoot_message_id) VALUES(4,'s111111111','chatwoot:3:7','Support','staff',?,?,75)"
    )
    .bind(body, at * 1000)
    .run()
  const identifier = await platformContactIdentifier(
    installation.diagnosticsBox,
    owner
  )
  let verified = false
  let forwarded = true
  let sender = 'Other'
  let closeOnRead = false
  let resolved = false
  vi.stubGlobal('fetch', async (url: URL) => {
    const path = new URL(url).pathname
    if (path.endsWith('/inboxes/7'))
      return Response.json({
        id: 7,
        channel_type: 'Channel::Api',
        hmac_mandatory: true,
      })
    if (path.endsWith('/conversations/19'))
      return Response.json({
        id: 19,
        account_id: 3,
        inbox_id: 7,
        updated_at: at,
        status: resolved ? 'resolved' : 'open',
        meta: {
          sender: { id: 23, identifier },
          channel: 'Channel::Api',
          hmac_verified: verified,
        },
      })
    if (
      path.endsWith('/conversations/19/messages') &&
      new URL(url).searchParams.has('before')
    )
      return Response.json({ payload: [] })
    if (path.endsWith('/conversations/19/messages')) resolved = closeOnRead
    if (path.endsWith('/conversations/19/messages'))
      return Response.json({
        payload: [
          {
            id: 75,
            sender: { type: 'user', id: 12, name: sender },
            conversation_id: 19,
            inbox_id: 7,
            account_id: 3,
            content_type: 'text',
            content: body,
            private: false,
            created_at: at,
            message_type: 1,
            content_attributes: forwarded ? { forwarded_message_id: 9 } : {},
          },
        ],
      })
    throw new Error('unexpected request')
  })
  try {
    const open = (version: string | null = null) =>
      api(owner, customer, 'PUT', { version, chatMessage: 4 }, e)
    expect((await open()).status).toBe(409)
    verified = true
    expect((await open()).status).toBe(409)
    forwarded = false
    expect((await open()).status).toBe(409)
    sender = 'Pat'
    closeOnRead = true
    expect((await open()).status).toBe(409)
    closeOnRead = false
    resolved = false
    await db.prepare("UPDATE support_tickets SET state='closed'").run()
    expect((await open()).status).toBe(409)
    await db.prepare("UPDATE support_tickets SET state='open'").run()
    await db
      .prepare('UPDATE support_chatwoot_links SET destination_blocked=1')
      .run()
    expect((await open()).status).toBe(409)
    await db
      .prepare('UPDATE support_chatwoot_links SET destination_blocked=0')
      .run()
    await db
      .prepare('UPDATE support_messages SET at=?')
      .bind((at - 1000) * 1000)
      .run()
    expect((await open()).status).toBe(409)
    await db
      .prepare('UPDATE support_messages SET at=?')
      .bind(at * 1000)
      .run()
    expect(
      (
        await (
          await api(owner, customer)
        ).json<{ version: string; until: number | null }>()
      ).until
    ).toBeNull()
    expect((await open()).status).toBe(200)
    const { version } = await (
      await api(owner, customer)
    ).json<{ version: string; until: number | null }>()
    expect((await open(version)).status).toBe(409)
    expect((await api(owner, customer, 'DELETE', { version })).ok).toBe(true)
    const closed = await (
      await api(owner, customer)
    ).json<{ version: string; until: number | null }>()
    expect((await open(closed.version)).status).toBe(409)
  } finally {
    vi.unstubAllGlobals()
  }
}, 30000)

it.each([
  'expiry',
  'revoke',
  'transfer',
  'rename',
  'membership',
  'job timeout',
])(
  'withholds a checked Reef result after %s',
  async (change) => {
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    try {
      expect(
        (await api(owner, customer, 'PUT', { version: null })).status
      ).toBe(200)
      const { version, until } = await (
        await api(owner, customer)
      ).json<{ version: string; until: number }>()
      expect(until).toBe(start + 15 * 60_000)
      clock.mockReturnValue(until - (change === 'job timeout' ? 90_000 : 5000))
      expect((await api(staff, desk, 'POST', { version })).status).toBe(200)
      const { job } = await (
        await runner('next')
      ).json<{ job: { expires_ms: number } }>()
      expect(job.expires_ms).toBe(Math.min(until, Date.now() + 60_000))
      expect(await (await runner('claim', job)).json()).toEqual({
        claimed: true,
      })
      expect((await runner('current', job)).status).toBe(200)
      const result = { state: 'connected', checkedAt: Date.now() }
      expect((await runner('record', job, 'checked')).status).toBe(200)

      if (change === 'expiry' || change === 'job timeout')
        clock.mockReturnValue(job.expires_ms)
      if (change === 'revoke')
        expect((await api(owner, customer, 'DELETE', { version })).status).toBe(
          200
        )
      if (change === 'membership') member = false
      const e = env(
        change === 'rename' ? 'c22222' : installation.diagnosticsBox,
        change === 'transfer' ? 'c22222' : installation.diagnosticsBox
      )
      expect((await runner('current', job, undefined, e)).status).toBe(409)
      expect((await runner('finish', job, result, e)).status).toBe(409)
      const read = await api(staff, desk, 'GET', undefined, e)
      if (
        change === 'transfer' ||
        change === 'rename' ||
        change === 'membership'
      ) {
        expect(read.status).toBe(404)
      } else if (change === 'job timeout') {
        expect(await read.json()).toMatchObject({
          until,
          job: { state: 'expired', checkedAt: null },
        })
        return
      } else {
        expect(await read.json()).toMatchObject({ until: null, job: null })
      }
      expect((await api(staff, desk, 'POST', { version }, e)).ok).toBe(false)
      expect(await (await runner('next')).json()).toMatchObject({ job: null })
    } finally {
      member = true
      clock.mockRestore()
    }
  },
  30000
)
