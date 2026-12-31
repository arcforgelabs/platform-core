import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory, Role } from '../keycloak'
import { handleRunner } from '../runner'

const OWNER = '11111111-1111-4111-8111-111111111111'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const USER = '33333333-3333-4333-8333-333333333333'
const OUTSIDER = '55555555-5555-4555-8555-555555555555'
const MEMBER2 = '44444444-4444-4444-8444-444444444444'
const ORIGIN = 'https://platform.example'

const records = [
  {
    name: 'cqrs00',
    account: 'cqrs00',
    label: 'Quarry',
    hostname: 'cqrs00.arcforge.space',
  },
  {
    name: 'b4x9tz',
    account: 'cqrs00',
    label: 'Sales',
    hostname: 'b4x9tz.arcforge.space',
  },
  {
    name: 'bzzz00',
    account: 'czed00',
    label: 'Zed',
    hostname: 'bzzz00.arcforge.space',
  },
]

let mf: Miniflare
let db: D1Database
let bucket: R2Bucket

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'devices-d1',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { CHECKOUT_DB: 'devices' },
          r2Buckets: { BOX_EXPORTS: 'exports' },
        },
      ],
    })
  )
  db = (await mf.getD1Database(
    'CHECKOUT_DB',
    'devices-d1'
  )) as unknown as D1Database
  bucket = (await mf.getR2Bucket(
    'BOX_EXPORTS',
    'devices-d1'
  )) as unknown as R2Bucket
  for (const file of [
    '0003_account_audit.sql',
    '0010_box_backups.sql',
    '0011_box_update_jobs.sql',
    '0012_box_imports.sql',
    '0013_box_support_jobs.sql',
    '0016_box_device_jobs.sql',
  ]) {
    const sql = readFileSync(`worker/migrations/${file}`, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    await db.batch(
      sql
        .split(';')
        .filter((s) => s.trim())
        .map((s) => db.prepare(s))
    )
  }
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})
beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM backup_requests'),
    db.prepare('DELETE FROM box_backups'),
    db.prepare('DELETE FROM account_audit'),
    db.prepare('DELETE FROM box_device_refusals'),
  ])
})

const roles: Record<string, Role> = {
  [OWNER]: 'owner',
  [ADMIN]: 'admin',
  [USER]: 'member',
  [MEMBER2]: 'member',
}
const dir = {
  supportGrant: async () => supportGrant,
  setSupportGrant: async (_account: string, _box: string, value: unknown) => {
    supportGrant = value
  },
  roleOf: async (account: string, uid: string) =>
    account === 'cqrs00' ? (roles[uid] ?? null) : null,
  // USER is on the Quarry box only; MEMBER2 is on no box.
  boxUsers: async (_a: string, box: string) =>
    box === 'cqrs00' ? [{ uid: USER, level: 'operate' }] : [],
  accountsOf: async (uid: string) =>
    roles[uid] ? [{ id: 'cqrs00', name: 'Quarry', role: roles[uid] }] : [],
} as unknown as AccountsDirectory
let supportGrant: unknown = null

const env = (over: Partial<Env> = {}): Env =>
  ({
    ASSETS: {} as Fetcher,
    CLAWS: {
      get: async () => JSON.stringify(records),
    } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: ORIGIN,
    CHECKOUT_DB: db,
    BOX_EXPORTS: bucket,
    RUNNER_ACCESS_AUD: 'runner-aud',
    RUNNER_CLIENT_ID: 'runner.access',
    ...over,
  }) as unknown as Env

function init(method: string, body?: unknown): RequestInit {
  if (body === undefined) return { method, headers: { origin: ORIGIN } }
  const text = JSON.stringify(body)
  return {
    method,
    body: text,
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'content-length': String(text.length),
    },
  }
}

const call = (
  uid: string,
  path: string,
  method = 'GET',
  body?: unknown,
  e = env()
) =>
  handleApi(new Request(`${ORIGIN}${path}`, init(method, body)), e, {
    verify: async () => ({
      email: 'x@quarry.example',
      name: 'x',
      uid,
      orgs: ['cqrs00'],
    }),
    directory: dir,
  })

const runner = (path: string, method = 'GET', body?: unknown) =>
  handleRunner(new Request(`${ORIGIN}${path}`, init(method, body)), env(), {
    verify: async () => {},
  })

const BASE = '/api/accounts/cqrs00/boxes/cqrs00/devices'
const REQ = '0f8fad5b-d9cb-469f-a165-70867728950e'
const DEV = 'ab'.repeat(32)
const LISTED = {
  requests: [
    {
      id: REQ,
      device_id: DEV,
      name: 'Jordan MacBook',
      platform: 'macos',
      roles: ['node'],
      requested_at: 1764000000000,
    },
  ],
  devices: [
    {
      id: 'cd'.repeat(32),
      name: 'Office PC',
      platform: 'windows',
      roles: ['node'],
      connected: true,
      last_seen: 1764000000000,
    },
  ],
}

type Devices = {
  can_approve: boolean
  requests: { id: string; name: string }[]
  devices: { id: string }[]
  job: { kind: string; state: string } | null
  last: { kind: string; state: string } | null
  checked_at: number | null
}

// The runner reads the box: it takes the queued read and reports the list.
async function read(list: unknown = LISTED) {
  const asks = (await (await runner('/api/runner/backups')).json()) as {
    requests: { id: string; kind: string; point: string | null }[]
  }
  const ask = asks.requests.find((r) => r.kind === 'devices')!
  expect(
    (
      await runner(`/api/runner/backups/${ask.id}`, 'POST', {
        state: 'running',
      })
    ).status
  ).toBe(200)
  return runner(`/api/runner/backups/${ask.id}`, 'POST', {
    state: 'done',
    report: list,
  })
}

async function finishOpen(state = 'done') {
  const asks = (await (await runner('/api/runner/backups')).json()) as {
    requests: { id: string; kind: string; point: string | null }[]
  }
  for (const a of asks.requests)
    expect(
      (await runner(`/api/runner/backups/${a.id}`, 'POST', { state })).status
    ).toBe(200)
  return asks.requests
}

describe('device routes', () => {
  it('a box user and the Owner or Admin see the list; others get 404', async () => {
    for (const uid of [OWNER, ADMIN, USER]) {
      const res = await call(uid, BASE)
      expect(res.status).toBe(200)
      const body = (await res.json()) as Devices
      expect(body).toMatchObject({
        requests: [],
        devices: [],
        job: null,
        checked_at: null,
      })
      expect(body.can_approve).toBe(uid !== USER)
    }
    expect((await call(MEMBER2, BASE)).status).toBe(404)
    expect((await call(OUTSIDER, BASE)).status).toBe(404)
    // A box of another account, named under this account, is not found.
    expect(
      (await call(OWNER, '/api/accounts/cqrs00/boxes/bzzz00/devices')).status
    ).toBe(404)
  })

  it('a box user asks for a read; the runner reports the list', async () => {
    expect((await call(USER, `${BASE}/check`, 'POST', {})).status).toBe(202)
    // A second read while one waits is the same ask.
    expect((await call(OWNER, `${BASE}/check`, 'POST', {})).status).toBe(202)
    expect(
      ((await (await call(USER, BASE)).json()) as Devices).job
    ).toMatchObject({ kind: 'devices', state: 'queued' })
    expect((await read()).status).toBe(200)
    const body = (await (await call(USER, BASE)).json()) as Devices
    expect(body.requests.map((r) => r.name)).toEqual(['Jordan MacBook'])
    expect(body.devices).toHaveLength(1)
    expect(body.job).toBeNull()
    expect(body.checked_at).toBeTypeOf('number')
  })

  it('a read that fails on the box shows as failed, not as never checked', async () => {
    expect((await call(USER, `${BASE}/check`, 'POST', {})).status).toBe(202)
    await finishOpen('failed')
    const body = (await (await call(USER, BASE)).json()) as Devices
    expect(body.job).toBeNull()
    expect(body.last).toMatchObject({ kind: 'devices', state: 'failed' })
  })

  it('the runner cannot report a list of the wrong shape', async () => {
    await call(OWNER, `${BASE}/check`, 'POST', {})
    const bad = await read({
      requests: [{ id: 'not-a-uuid', device_id: DEV }],
      devices: [],
    })
    expect(bad.status).toBe(400)
  })

  it('only an Owner or Admin approves, refuses or removes, one job at a time', async () => {
    await call(OWNER, `${BASE}/check`, 'POST', {})
    await read()
    expect(
      (
        await call(USER, `${BASE}/requests/${REQ}`, 'POST', {
          action: 'approve',
        })
      ).status
    ).toBe(403)
    expect(
      (await call(ADMIN, `${BASE}/requests/${REQ}`, 'POST', { action: 'yes' }))
        .status
    ).toBe(400)
    // An id the box did not list is not found.
    expect(
      (
        await call(
          ADMIN,
          `${BASE}/requests/1b4e28ba-2fa1-41d2-883f-0016d3cca427`,
          'POST',
          { action: 'approve' }
        )
      ).status
    ).toBe(404)
    expect(
      (
        await call(ADMIN, `${BASE}/requests/${REQ}`, 'POST', {
          action: 'approve',
        })
      ).status
    ).toBe(202)
    // The box has one job at a time.
    expect(
      (
        await call(OWNER, `${BASE}/requests/${REQ}`, 'POST', {
          action: 'refuse',
        })
      ).status
    ).toBe(409)
    const [job] = await finishOpen()
    expect(job).toMatchObject({ kind: 'device-approve', point: REQ })
    const after = (await (await call(USER, BASE)).json()) as Devices
    expect(after.last).toMatchObject({ kind: 'device-approve', state: 'done' })

    expect(
      (await call(USER, `${BASE}/${'cd'.repeat(32)}`, 'DELETE')).status
    ).toBe(403)
    expect(
      (await call(OWNER, `${BASE}/${'ef'.repeat(32)}`, 'DELETE')).status
    ).toBe(404)
    expect(
      (await call(OWNER, `${BASE}/${'cd'.repeat(32)}`, 'DELETE')).status
    ).toBe(202)
    const [remove] = await finishOpen('failed')
    expect(remove).toMatchObject({
      kind: 'device-remove',
      point: 'cd'.repeat(32),
    })

    const actions = await db
      .prepare('SELECT action, target FROM account_audit ORDER BY at')
      .all<{ action: string; target: string }>()
    expect(actions.results).toEqual([
      { action: 'box.device-approve', target: `cqrs00/${REQ}` },
      { action: 'box.device-remove', target: `cqrs00/${'cd'.repeat(32)}` },
    ])
  })

  it('an Owner or Admin connects their own computer with no approval step', async () => {
    expect((await call(USER, `${BASE}/connect`, 'POST', {})).status).toBe(403)
    expect((await call(ADMIN, `${BASE}/connect`, 'POST', {})).status).toBe(202)
    const asks = (await (await runner('/api/runner/backups')).json()) as {
      requests: { id: string; kind: string; point: string }[]
    }
    const ask = asks.requests[0]
    expect(ask.kind).toBe('device-auto')
    expect(Number(ask.point)).toBeGreaterThan(0)
    await runner(`/api/runner/backups/${ask.id}`, 'POST', { state: 'running' })
    const done = await runner(`/api/runner/backups/${ask.id}`, 'POST', {
      state: 'done',
      report: {
        requests: [],
        devices: LISTED.devices,
        approved: 'cd'.repeat(32),
      },
    })
    expect(done.status).toBe(200)
    const body = (await (await call(USER, BASE)).json()) as Devices & {
      last: { approved: string }
    }
    expect(body.devices).toHaveLength(1)
    expect(body.last).toMatchObject({
      kind: 'device-auto',
      state: 'done',
      approved: 'cd'.repeat(32),
    })
  })

  it('a refused computer stays refused until an Owner or Admin takes it back', async () => {
    await call(OWNER, `${BASE}/check`, 'POST', {})
    await read()
    expect(
      (
        await call(ADMIN, `${BASE}/requests/${REQ}`, 'POST', {
          action: 'refuse',
        })
      ).status
    ).toBe(202)
    await finishOpen()
    // The same computer asks again with a new request: it is hidden.
    await call(OWNER, `${BASE}/check`, 'POST', {})
    await read({
      ...LISTED,
      requests: [
        { ...LISTED.requests[0], id: '1b4e28ba-2fa1-41d2-883f-0016d3cca427' },
      ],
    })
    const member = (await (await call(USER, BASE)).json()) as Devices & {
      refused: unknown[]
    }
    expect(member.requests).toEqual([])
    expect(member.refused).toEqual([])
    const owner = (await (await call(OWNER, BASE)).json()) as Devices & {
      refused: { device_id: string; name: string }[]
    }
    expect(owner.requests).toEqual([])
    expect(owner.refused).toMatchObject([
      { device_id: DEV, name: 'Jordan MacBook' },
    ])
    expect(
      await (await runner('/api/runner/boxes/cqrs00/devices/refused')).json()
    ).toEqual({ devices: [DEV] })
    // Take it back: only an Owner or Admin.
    expect((await call(USER, `${BASE}/refusals/${DEV}`, 'DELETE')).status).toBe(
      403
    )
    expect(
      (await call(OWNER, `${BASE}/refusals/${DEV}`, 'DELETE')).status
    ).toBe(200)
    expect(
      (await call(OWNER, `${BASE}/refusals/${DEV}`, 'DELETE')).status
    ).toBe(404)
    const again = (await (await call(OWNER, BASE)).json()) as Devices
    expect(again.requests.map((r) => r.id)).toEqual([
      '1b4e28ba-2fa1-41d2-883f-0016d3cca427',
    ])
    // Refuse again, then approve it: the approval changes the no.
    await call(
      OWNER,
      `${BASE}/requests/1b4e28ba-2fa1-41d2-883f-0016d3cca427`,
      'POST',
      { action: 'refuse' }
    )
    await finishOpen()
    expect(
      (
        await call(
          OWNER,
          `${BASE}/requests/1b4e28ba-2fa1-41d2-883f-0016d3cca427`,
          'POST',
          { action: 'approve' }
        )
      ).status
    ).toBe(202)
    expect(
      await (await runner('/api/runner/boxes/cqrs00/devices/refused')).json()
    ).toEqual({ devices: [] })
  })

  it('a device job never runs beside a backup shutdown', async () => {
    expect(
      (await call(OWNER, '/api/backups/cqrs00', 'POST', { on: false })).status
    ).toBe(202)
    expect((await call(USER, `${BASE}/check`, 'POST', {})).status).toBe(409)
  })
})
