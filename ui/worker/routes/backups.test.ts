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
const ORIGIN = 'https://platform.example'
const POINT = '20261117T060000Z-a1b2c3d4.tar.gz'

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
          name: 'backups-d1',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { CHECKOUT_DB: 'backups' },
          r2Buckets: { BOX_EXPORTS: 'exports' },
        },
      ],
    })
  )
  db = (await mf.getD1Database(
    'CHECKOUT_DB',
    'backups-d1'
  )) as unknown as D1Database
  bucket = (await mf.getR2Bucket(
    'BOX_EXPORTS',
    'backups-d1'
  )) as unknown as R2Bucket
  for (const file of [
    '0003_account_audit.sql',
    '0010_box_backups.sql',
    '0011_box_update_jobs.sql',
    '0012_box_imports.sql',
    '0013_box_support_jobs.sql',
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
  ])
})

const roles: Record<string, Role> = {
  [OWNER]: 'owner',
  [ADMIN]: 'admin',
  [USER]: 'member',
}
const dir = {
  supportGrant: async () => supportGrant,
  setSupportGrant: async (_account: string, _box: string, value: unknown) => {
    supportGrant = value
  },
  roleOf: async (account: string, uid: string) =>
    account === 'cqrs00' ? (roles[uid] ?? null) : null,
  inGroup: async (_a: string, uid: string, path: string) =>
    blockedNow.has(`${path}:${uid}`),
  accountsOf: async (uid: string) =>
    roles[uid] ? [{ id: 'cqrs00', name: 'Quarry', role: roles[uid] }] : [],
} as unknown as AccountsDirectory
let supportGrant: unknown = null
const blockedNow = new Set<string>()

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

type Listed = {
  claw: string
  state: string
  points: { id: string }[]
  job?: { kind: string; state: string }
  restore?: { state: string; point: string }
  export?: { id: string; state: string }
  update?: { state: string; at: string }
  import?: { id: string; state: string; report?: Record<string, unknown> }
}

// One import part from the person's browser: raw bytes, from the console.
const putPart = (
  path: string,
  bytes: string,
  type = 'application/octet-stream',
  uid = OWNER
) =>
  handleApi(
    new Request(`${ORIGIN}${path}`, {
      method: 'PUT',
      body: bytes,
      headers: {
        origin: ORIGIN,
        'content-type': type,
        'content-length': String(bytes.length),
      },
    }),
    env(),
    {
      verify: async () => ({
        email: 'x@quarry.example',
        name: 'x',
        uid,
        orgs: ['cqrs00'],
      }),
      directory: dir,
    }
  )

describe('backup routes', () => {
  it('lists the boxes an Owner or Admin manages without assuming an unreported schedule', async () => {
    for (const uid of [OWNER, ADMIN]) {
      const res = await call(uid, '/api/backups')
      expect(res.status).toBe(200)
      const boxes = (await res.json()) as Listed[]
      expect(boxes.map((b) => b.claw)).toEqual(['cqrs00', 'b4x9tz'])
      expect(boxes[0]).toMatchObject({
        state: 'unknown',
        points: [],
        importAvailable: true,
      })
    }
    expect(await (await call(USER, '/api/backups')).json()).toEqual([])
  })

  it('leaves out a box the Admin is blocked from', async () => {
    blockedNow.add(`boxes/b4x9tz/blocked:${ADMIN}`)
    try {
      const boxes = (await (
        await call(ADMIN, '/api/backups')
      ).json()) as Listed[]
      expect(boxes.map((b) => b.claw)).toEqual(['cqrs00'])
    } finally {
      blockedNow.clear()
    }
  })

  it('reports import unavailable without archive storage and rejects the upload', async () => {
    const withoutStorage = env({ BOX_EXPORTS: undefined })
    const [box] = (await (
      await call(OWNER, '/api/backups', 'GET', undefined, withoutStorage)
    ).json()) as Listed[]
    expect(box).toMatchObject({ importAvailable: false })
    expect(
      (
        await call(
          OWNER,
          `/api/claws/${box.claw}/import`,
          'POST',
          { bytes: 20 },
          withoutStorage
        )
      ).status
    ).toBe(404)
  })

  it('a User or an outsider cannot act on a box; another account is not found', async () => {
    expect(
      (await call(USER, '/api/backups/cqrs00/now', 'POST', {})).status
    ).toBe(403)
    expect(
      (await call(OUTSIDER, '/api/backups/cqrs00/now', 'POST', {})).status
    ).toBe(404)
    expect(
      (await call(OWNER, '/api/backups/bzzz00/now', 'POST', {})).status
    ).toBe(404)
    expect(
      (await call(OWNER, '/api/claws/bzzz00/export', 'POST', {})).status
    ).toBe(404)
    const rows = await db
      .prepare('SELECT count(*) AS n FROM backup_requests')
      .first<{ n: number }>()
    expect(rows!.n).toBe(0)
  })

  it('refuses new schedules and manual uploads before queuing work', async () => {
    expect(
      (await call(OWNER, '/api/backups/cqrs00', 'POST', { on: true })).status
    ).toBe(409)
    expect(
      (await call(ADMIN, '/api/backups/cqrs00/now', 'POST', {})).status
    ).toBe(409)
    expect(
      await db.prepare('SELECT count(*) AS n FROM backup_requests').first()
    ).toEqual({ n: 0 })
  })

  it('records one ask at a time per box, with an audit row', async () => {
    const res = await call(ADMIN, '/api/backups/cqrs00', 'POST', { on: false })
    expect(res.status).toBe(202)
    const { request } = (await res.json()) as { request: string }
    expect(
      (await call(OWNER, '/api/backups/cqrs00', 'POST', { on: false })).status
    ).toBe(409)
    // Another box is free.
    expect(
      (await call(OWNER, '/api/backups/b4x9tz', 'POST', { on: false })).status
    ).toBe(202)
    const audit = await db
      .prepare('SELECT action, target FROM account_audit ORDER BY at')
      .all()
    expect(audit.results).toEqual([
      { action: 'backup.off', target: 'cqrs00' },
      { action: 'backup.off', target: 'b4x9tz' },
    ])
    const [box] = (await (await call(OWNER, '/api/backups')).json()) as Listed[]
    expect(box.job).toEqual({ kind: 'off', state: 'queued' })
    expect(request).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('an update is a box job: Owner or Admin only, never beside a backup', async () => {
    expect(
      (await call(USER, '/api/claws/cqrs00/update', 'POST', {})).status
    ).toBe(403)
    expect(
      (await call(OWNER, '/api/claws/bzzz00/update', 'POST', {})).status
    ).toBe(404)
    const res = await call(ADMIN, '/api/claws/cqrs00/update', 'POST', {})
    expect(res.status).toBe(202)
    const { request } = (await res.json()) as { request: string }
    // The box runs one job at a time.
    expect(
      (await call(OWNER, '/api/backups/cqrs00', 'POST', { on: false })).status
    ).toBe(409)
    const [box] = (await (await call(OWNER, '/api/backups')).json()) as Listed[]
    expect(box.job).toEqual({ kind: 'update', state: 'queued' })
    expect(box.update?.state).toBe('queued')
    const audit = await db
      .prepare('SELECT action, target FROM account_audit')
      .all()
    expect(audit.results).toEqual([{ action: 'box.update', target: 'cqrs00' }])
    // The runner gets it like a backup ask and reports it done.
    const asks = (await (await runner('/api/runner/backups')).json()) as {
      requests: { id: string; kind: string }[]
    }
    expect(asks.requests).toMatchObject([{ id: request, kind: 'update' }])
    expect(
      (
        await runner(`/api/runner/backups/${request}`, 'POST', {
          state: 'done',
        })
      ).status
    ).toBe(200)
    const [after] = (await (
      await call(OWNER, '/api/backups')
    ).json()) as Listed[]
    expect(after.job).toBeUndefined()
    expect(after.update?.state).toBe('done')
  })

  it('restore is support only in V0: it says so and records no ask', async () => {
    const res = await call(OWNER, '/api/backups/cqrs00/restore', 'POST', {
      point: POINT,
      confirm: 'Quarry',
    })
    expect(res.status).toBe(501)
    expect(((await res.json()) as { error: string }).error).toMatch(
      /Contact Arc Forge support/
    )
    expect(
      (await call(USER, '/api/backups/cqrs00/restore', 'POST', {})).status
    ).toBe(403)
    const rows = await db
      .prepare('SELECT count(*) AS n FROM backup_requests')
      .first<{ n: number }>()
    expect(rows!.n).toBe(0)
  })

  it('says delete is not available yet, and records no ask', async () => {
    const one = await call(OWNER, `/api/backups/cqrs00/${POINT}`, 'DELETE')
    expect(one.status).toBe(501)
    expect(((await one.json()) as { error: string }).error).toMatch(
      /not available yet/
    )
    expect((await call(OWNER, '/api/backups/cqrs00', 'DELETE')).status).toBe(
      501
    )
    // Still only for the box's Owners and Admins.
    expect((await call(USER, '/api/backups/cqrs00', 'DELETE')).status).toBe(403)
    const rows = await db
      .prepare('SELECT count(*) AS n FROM backup_requests')
      .first<{ n: number }>()
    expect(rows!.n).toBe(0)
  })
})

describe('backup runner routes and export download', () => {
  it('the runner pulls asks, reports progress and the box list', async () => {
    await call(OWNER, '/api/backups/cqrs00', 'POST', { on: false })
    const { requests } = (await (
      await runner('/api/runner/backups')
    ).json()) as {
      requests: { id: string; box_id: string; kind: string }[]
    }
    expect(requests).toMatchObject([{ box_id: 'cqrs00', kind: 'off' }])
    const id = requests[0].id
    expect(
      (await runner(`/api/runner/backups/${id}`, 'POST', { state: 'running' }))
        .status
    ).toBe(200)
    expect(
      (await runner(`/api/runner/backups/${id}`, 'POST', { state: 'done' }))
        .status
    ).toBe(200)
    // Finished stays finished; the same report again is fine.
    expect(
      (await runner(`/api/runner/backups/${id}`, 'POST', { state: 'done' }))
        .status
    ).toBe(200)
    expect(
      (await runner(`/api/runner/backups/${id}`, 'POST', { state: 'failed' }))
        .status
    ).toBe(409)
    const report = {
      state: 'on',
      points: [{ id: POINT, at: '2026-11-17T06:00:00Z', kind: 'manual' }],
    }
    expect(
      (await runner('/api/runner/boxes/cqrs00/backups', 'POST', report)).status
    ).toBe(200)
    const bad = {
      state: 'on',
      points: [{ id: '../x', at: 'now', kind: 'manual' }],
    }
    expect(
      (await runner('/api/runner/boxes/cqrs00/backups', 'POST', bad)).status
    ).toBe(400)
    const [box] = (await (await call(OWNER, '/api/backups')).json()) as Listed[]
    expect(box.points.map((p) => p.id)).toEqual([POINT])
    expect(box.job).toBeUndefined()
  })

  it('a done export downloads once the runner names its archive', async () => {
    const { request } = (await (
      await call(OWNER, '/api/claws/cqrs00/export', 'POST', {})
    ).json()) as {
      request: string
    }
    const path = `/api/claws/cqrs00/export/${request}`
    expect((await call(OWNER, path)).status).toBe(404)
    // A done export must name its own archive.
    expect(
      (
        await runner(`/api/runner/backups/${request}`, 'POST', {
          state: 'done',
        })
      ).status
    ).toBe(400)
    const other = 'exports/b4x9tz/' + request + '.tar.gz'
    expect(
      (
        await runner(`/api/runner/backups/${request}`, 'POST', {
          state: 'done',
          object: other,
        })
      ).status
    ).toBe(400)
    const object = `exports/cqrs00/${request}.tar.gz`
    const report = (body: unknown) =>
      runner(`/api/runner/backups/${request}`, 'POST', body)
    // Not in the bucket yet: not done.
    expect((await report({ state: 'done', object })).status).toBe(400)
    // An upload needs the ask running first.
    const start = () =>
      runner(`/api/runner/backups/${request}/upload`, 'POST', {})
    expect((await start()).status).toBe(400)
    expect((await report({ state: 'running' })).status).toBe(200)
    const { upload, part_bytes } = (await (await start()).json()) as {
      upload: string
      part_bytes: number
    }
    expect(part_bytes).toBe(32 * 1024 * 1024)
    const put = await handleRunner(
      new Request(
        `${ORIGIN}/api/runner/backups/${request}/upload/1?upload=${encodeURIComponent(upload)}`,
        {
          method: 'PUT',
          body: 'synthetic archive',
          headers: { 'content-length': '17' },
        }
      ),
      env(),
      { verify: async () => {} }
    )
    expect(put.status).toBe(200)
    const { etag } = (await put.json()) as { etag: string }
    const finish = (parts: unknown) =>
      runner(`/api/runner/backups/${request}/upload/done`, 'POST', {
        upload,
        parts,
      })
    expect((await finish([{ part: 2, etag }])).status).toBe(400)
    expect(await (await finish([{ part: 1, etag }])).json()).toEqual({ object })
    expect((await report({ state: 'done', object })).status).toBe(200)
    const res = await call(OWNER, path)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain(
      'cqrs00-openclaw-backup.tar.gz'
    )
    expect(await res.text()).toBe('synthetic archive')
    expect((await call(USER, path)).status).toBe(403)
    // After a day the link is gone.
    await db
      .prepare('UPDATE backup_requests SET updated_at = ? WHERE id = ?')
      .bind(Date.now() - 25 * 60 * 60 * 1000, request)
      .run()
    expect((await call(OWNER, path)).status).toBe(404)
    const [box] = (await (await call(OWNER, '/api/backups')).json()) as Listed[]
    expect(box.export).toMatchObject({ id: request, state: 'expired' })
  })

  it('an Owner uploads a stock archive; the runner takes it, reports, and the upload goes', async () => {
    const start = await call(OWNER, '/api/claws/b4x9tz/import', 'POST', {
      bytes: 22,
    })
    expect(start.status).toBe(201)
    const { request, upload, part_bytes } = (await start.json()) as {
      request: string
      upload: string
      part_bytes: number
    }
    expect(part_bytes).toBe(32 * 1024 * 1024)
    // Not the runner's yet: the upload is not whole.
    let open = (await (await runner('/api/runner/backups')).json()) as {
      requests: { id: string }[]
    }
    expect(open.requests).toEqual([])
    // Another job on the box waits for the upload.
    expect(
      (await call(OWNER, '/api/backups/b4x9tz', 'POST', { on: false })).status
    ).toBe(409)
    const part = `/api/claws/b4x9tz/import/${request}/1?upload=${encodeURIComponent(upload)}`
    // A cross-site form cannot send a part.
    expect((await putPart(part, 'x', 'text/plain')).status).toBe(415)
    expect((await putPart(part, 'x', undefined, USER)).status).toBe(403)
    const put = await putPart(part, 'synthetic stock archive')
    expect(put.status).toBe(200)
    const { etag } = (await put.json()) as { etag: string }
    const done = await call(
      OWNER,
      `/api/claws/b4x9tz/import/${request}/done`,
      'POST',
      { upload, parts: [{ part: 1, etag }] }
    )
    expect(done.status).toBe(202)
    const object = `imports/b4x9tz/${request}.tar.gz`
    expect(await bucket.head(object)).not.toBeNull()
    open = (await (await runner('/api/runner/backups')).json()) as {
      requests: { id: string; kind: string }[]
    }
    expect(open.requests).toMatchObject([{ id: request, kind: 'import' }])
    const get = () => runner(`/api/runner/backups/${request}/import`)
    // The archive goes only to a running ask.
    expect((await get()).status).toBe(409)
    const report = (body: unknown) =>
      runner(`/api/runner/backups/${request}`, 'POST', body)
    expect((await report({ state: 'running' })).status).toBe(200)
    const archive = await get()
    expect(archive.status).toBe(200)
    expect(await archive.text()).toBe('synthetic stock archive')
    // An import names no object, and only a finished one carries a report.
    expect(
      (
        await report({
          state: 'done',
          object: `exports/b4x9tz/${request}.tar.gz`,
        })
      ).status
    ).toBe(400)
    expect(
      (await report({ state: 'running', report: { result: 'ok' } })).status
    ).toBe(400)
    const result = {
      result: 'ok',
      imported: 'main',
      agents: 1,
      plugins: ['voice-call'],
      channels: ['telegram'],
    }
    expect((await report({ state: 'done', report: result })).status).toBe(200)
    expect(await bucket.head(object)).toBeNull()
    expect((await get()).status).toBe(409)
    const boxes = (await (await call(OWNER, '/api/backups')).json()) as Listed[]
    expect(boxes.find((b) => b.claw === 'b4x9tz')!.import).toMatchObject({
      id: request,
      state: 'done',
      report: result,
    })
    const audit = await db
      .prepare(
        `SELECT action FROM account_audit WHERE action = 'backup.import'`
      )
      .all()
    expect(audit.results.length).toBe(2)
  })

  it('an import is for an Owner or Admin, at most 5 GB, and a stale upload frees the box', async () => {
    expect(
      (await call(USER, '/api/claws/cqrs00/import', 'POST', { bytes: 1 }))
        .status
    ).toBe(403)
    expect(
      (
        await call(OWNER, '/api/claws/cqrs00/import', 'POST', {
          bytes: 5 * 1024 ** 3 + 1,
        })
      ).status
    ).toBe(413)
    expect(
      (await call(OWNER, '/api/claws/cqrs00/import', 'POST', { bytes: 0 }))
        .status
    ).toBe(400)
    const first = await call(ADMIN, '/api/claws/cqrs00/import', 'POST', {
      bytes: 10,
    })
    expect(first.status).toBe(201)
    expect(
      (await call(OWNER, '/api/claws/cqrs00/import', 'POST', { bytes: 10 }))
        .status
    ).toBe(409)
    const { request } = (await first.json()) as { request: string }
    await db
      .prepare('UPDATE backup_requests SET updated_at = ? WHERE id = ?')
      .bind(Date.now() - 25 * 60 * 60 * 1000, request)
      .run()
    expect(
      (await call(OWNER, '/api/claws/cqrs00/import', 'POST', { bytes: 10 }))
        .status
    ).toBe(201)
    const old = await db
      .prepare('SELECT state FROM backup_requests WHERE id = ?')
      .bind(request)
      .first<{ state: string }>()
    expect(old!.state).toBe('failed')
  })

  it('answers 404 with no database', async () => {
    const res = await call(
      OWNER,
      '/api/backups',
      'GET',
      undefined,
      env({ CHECKOUT_DB: undefined })
    )
    expect(res.status).toBe(404)
  })
})

describe('support grants through the authenticated console and durable box runner', () => {
  const path = '/api/claws/b4x9tz/support'
  const grant = () => ({
    until: new Date(Date.now() + 3600000).toISOString(),
    reason: 'Investigate SSH',
  })

  it('stores an Owner/Admin grant, queues a short job and records End now without claiming host termination', async () => {
    for (const uid of [OWNER, ADMIN]) {
      const res = await call(uid, path, 'PUT', grant())
      expect(res.status).toBe(202)
      expect(supportGrant).toMatchObject({
        granted_by: uid,
        reason: 'Investigate SSH',
      })
    }
    const asks = await handleRunner(
      new Request(ORIGIN + '/api/runner/backups'),
      env(),
      { verify: async () => {} }
    )
    const queued = (await asks.json()) as {
      requests: { id: string; kind: string }[]
    }
    expect(queued.requests).toHaveLength(2)
    expect(queued.requests.every((r) => r.kind === 'support')).toBe(true)
    const ended = await call(ADMIN, path, 'DELETE')
    expect(ended.status).toBe(202)
    expect(supportGrant).toMatchObject({ until: null, granted_by: ADMIN })
    const state = await call(OWNER, path)
    expect(await state.json()).toMatchObject({
      grant: { until: null },
      job: { state: 'queued' },
      host_status: 'unverified',
      events: expect.arrayContaining([
        { actor_uid: ADMIN, action: 'support.end', at: expect.any(Number) },
      ]),
    })
  })

  it('refuses members, outsiders, another account box and invalid or overlong grants before storing anything', async () => {
    supportGrant = null
    for (const [uid, target, expected] of [
      [USER, path, 403],
      [OUTSIDER, path, 404],
      [OWNER, '/api/claws/bzzz00/support', 404],
    ] as const) {
      expect((await call(uid, target, 'PUT', grant())).status).toBe(expected)
      expect((await call(uid, target, 'DELETE')).status).toBe(expected)
    }
    for (const body of [
      { ...grant(), until: new Date(Date.now() + 8 * 86400000).toISOString() },
      { ...grant(), until: new Date(0).toISOString() },
      { ...grant(), granted_by: ADMIN },
      { ...grant(), reason: '' },
    ]) {
      expect((await call(OWNER, path, 'PUT', body)).status).toBe(400)
    }
    expect(supportGrant).toBeNull()
    expect(
      (await db.prepare('SELECT id FROM backup_requests').all()).results
    ).toEqual([])
  })
})
