import { describe, expect, it } from 'vitest'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory, BoxLevel, BoxUser, Role } from '../keycloak'

const OWNER = '11111111-1111-4111-8111-111111111111'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const USER = '33333333-3333-4333-8333-333333333333'
const OTHER = '44444444-4444-4444-8444-444444444444'
const SECOND_ADMIN = '66666666-6666-4666-8666-666666666666'
const OUTSIDER = '55555555-5555-4555-8555-555555555555'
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
  // A version 1 email_code record: no account, never an account box.
  {
    name: 'cacme0',
    label: 'Acme',
    hostname: 'cacme0.arcforge.space',
    emails: ['ann@acme.example'],
  },
]

function fakeDir(blocked: Record<string, string[]> = {}) {
  const roles: Record<string, Role> = {
    [OWNER]: 'owner',
    [ADMIN]: 'admin',
    [SECOND_ADMIN]: 'admin',
    [USER]: 'member',
    [OTHER]: 'member',
  }
  const boxes: Record<string, BoxUser[]> = {
    cqrs00: [{ uid: USER, email: 'user@quarry.example', level: 'operate' }],
    b4x9tz: [
      { uid: OTHER, email: 'other@quarry.example', level: 'administer' },
    ],
  }
  const calls: unknown[] = []
  const dir = {
    roleOf: async (account: string, uid: string) =>
      account === 'cqrs00' ? (roles[uid] ?? null) : null,
    boxUsers: async (_a: string, box: string) => boxes[box] ?? [],
    groupMemberIds: async (_a: string, path: string) =>
      blocked[path.split('/')[1]] ?? [],
    inGroup: async (_a: string, uid: string, path: string) =>
      (blocked[path.split('/')[1]] ?? []).includes(uid),
    setInGroup: async (
      account: string,
      uid: string,
      path: string,
      on: boolean
    ) => {
      calls.push(['group', account, uid, path, on])
    },
    setBoxUser: async (
      account: string,
      box: string,
      uid: string,
      level: BoxLevel | null
    ) => {
      calls.push([account, box, uid, level])
    },
  } as unknown as AccountsDirectory
  return { dir, calls }
}

const env = (sent: unknown[] = []): Env =>
  ({
    ASSETS: {} as Fetcher,
    CLAWS: {
      get: async () => JSON.stringify(records),
    } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: ORIGIN,
    PROVISIONING_QUEUE: { send: async (m: unknown) => void sent.push(m) },
  }) as unknown as Env

const as = (uid: string) => async () => ({
  email: 'x@quarry.example',
  name: 'x',
  uid,
  orgs: ['cqrs00'],
})

const call = (
  uid: string,
  path: string,
  method = 'GET',
  body?: unknown,
  e = env(),
  blocked: Record<string, string[]> = {}
) => {
  const { dir, calls } = fakeDir(blocked)
  const init: RequestInit = { method, headers: { origin: ORIGIN } }
  if (body !== undefined) {
    const text = JSON.stringify(body)
    init.body = text
    init.headers = {
      origin: ORIGIN,
      'content-type': 'application/json',
      'content-length': String(text.length),
    }
  }
  return handleApi(new Request(`${ORIGIN}${path}`, init), e, {
    verify: as(uid),
    directory: dir,
  }).then((res) => ({ res, calls }))
}

describe('managed Systems inventory', () => {
  const path = '/api/accounts/cqrs00/systems'
  it('lists assigned computers without backups, links or other accounts', async () => {
    const { res } = await call(USER, path)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      accountId: 'cqrs00',
      computers: [
        {
          computerId: 'cqrs00',
          label: 'Quarry',
          backupClawId: null,
          capabilities: { resourceHistory: false, desktop: false },
          history: null,
          desktop: null,
        },
      ],
    })
    expect((await call(OUTSIDER, path)).res.status).toBe(404)
    expect((await call(OWNER, path, 'POST', {})).res.status).toBe(405)
  })
  it('returns backup IDs only within management permission', async () => {
    const e = { ...env(), CHECKOUT_DB: {} as D1Database }
    for (const uid of [USER, ADMIN, OWNER]) {
      const { res } = await call(uid, path, 'GET', undefined, e)
      expect(await res.json()).toMatchObject({
        computers: expect.arrayContaining([
          expect.objectContaining({
            computerId: 'cqrs00',
            backupClawId: uid === USER ? null : 'cqrs00',
          }),
        ]),
      })
    }
  })
  it('distinguishes blocked, empty and missing inventory', async () => {
    const blocked = { cqrs00: [ADMIN, USER] }
    const list = async (uid: string) =>
      (await call(uid, path, 'GET', undefined, env(), blocked)).res.json()
    expect(await list(ADMIN)).toMatchObject({
      computers: [{ computerId: 'b4x9tz' }],
    })
    expect(await list(USER)).toEqual({ accountId: 'cqrs00', computers: [] })
    expect(await list(OWNER)).toMatchObject({
      computers: [{ computerId: 'cqrs00' }, { computerId: 'b4x9tz' }],
    })
    for (const raw of [
      null,
      JSON.stringify([...records, records[0]]),
      JSON.stringify([{ ...records[0], hostname: 'bad hostname' }]),
      JSON.stringify([
        ...records,
        { account: 'cqrs00', hostname: 'valid.example' },
      ]),
    ]) {
      const e = env()
      e.CLAWS = { get: async () => raw } as unknown as KVNamespace
      expect((await call(OWNER, path, 'GET', undefined, e)).res.status).toBe(
        503
      )
    }
  })
})

describe('box routes', () => {
  it('Owners and Admins see every box of the account with its users', async () => {
    for (const uid of [OWNER, ADMIN]) {
      const { res } = await call(uid, '/api/accounts/cqrs00/boxes')
      expect(res.status).toBe(200)
      const { boxes } = (await res.json()) as {
        boxes: { id: string; users?: BoxUser[] }[]
      }
      expect(boxes.map((b) => b.id)).toEqual(['cqrs00', 'b4x9tz'])
      expect(boxes[0].users).toEqual([
        { uid: USER, email: 'user@quarry.example', level: 'operate' },
      ])
    }
  })

  it('a User sees only the boxes they are on, with no user lists', async () => {
    const { res } = await call(USER, '/api/accounts/cqrs00/boxes')
    expect(await res.json()).toEqual({
      boxes: [
        {
          id: 'cqrs00',
          label: 'Quarry',
          url: 'https://cqrs00.arcforge.space/',
        },
      ],
    })
  })

  it('an outsider gets 404 on every box route of the account', async () => {
    for (const [path, method, body] of [
      ['/api/accounts/cqrs00/boxes', 'GET', undefined],
      [
        `/api/accounts/cqrs00/boxes/b4x9tz/users/${USER}`,
        'PUT',
        { level: 'operate' },
      ],
      [`/api/accounts/cqrs00/boxes/b4x9tz/users/${USER}`, 'DELETE', undefined],
    ] as const) {
      const { res, calls } = await call(OUTSIDER, path, method, body)
      expect(res.status, `${method} ${path}`).toBe(404)
      expect(calls).toEqual([])
    }
  })

  it('a User may not change box users', async () => {
    const { res, calls } = await call(
      USER,
      `/api/accounts/cqrs00/boxes/b4x9tz/users/${USER}`,
      'PUT',
      { level: 'administer' }
    )
    expect(res.status).toBe(403)
    expect(calls).toEqual([])
  })

  it('protects owners, peers, self and nonmembers on both grant operations', async () => {
    const sent: unknown[] = []
    for (const [caller, target, status] of [
      [OWNER, OWNER, 403],
      [ADMIN, OWNER, 403],
      [ADMIN, ADMIN, 403],
      [ADMIN, SECOND_ADMIN, 403],
      [OWNER, OUTSIDER, 404],
    ] as const) {
      for (const method of ['PUT', 'DELETE']) {
        const { res, calls } = await call(
          caller,
          '/api/accounts/cqrs00/boxes/b4x9tz/users/' + target,
          method,
          method === 'PUT' ? { level: 'administer' } : undefined,
          env(sent)
        )
        expect(res.status).toBe(status)
        expect(calls).toEqual([])
      }
    }
    expect(sent).toEqual([])
  })

  it('refuses an ineffective customer admin downgrade', async () => {
    const { res, calls } = await call(
      OWNER,
      '/api/accounts/cqrs00/boxes/b4x9tz/users/' + ADMIN,
      'PUT',
      { level: 'operate' }
    )
    expect(res.status).toBe(409)
    expect(calls).toEqual([])
  })

  it('an Admin adds a person to a box and the job gets a hint', async () => {
    const sent: unknown[] = []
    const { res, calls } = await call(
      ADMIN,
      `/api/accounts/cqrs00/boxes/b4x9tz/users/${USER}`,
      'PUT',
      { level: 'operate' },
      env(sent)
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      box: 'b4x9tz',
      uid: USER,
      level: 'operate',
      applied: false,
    })
    expect(calls).toEqual([['cqrs00', 'b4x9tz', USER, 'operate']])
    expect(sent).toEqual([
      expect.objectContaining({
        schema_version: 1,
        source: 'console',
        kind: 'box.users',
        account_id: 'cqrs00',
        box_id: 'b4x9tz',
      }),
    ])
  })

  it('DELETE removes a person from a box, with an audit row', async () => {
    const rows: unknown[][] = []
    const db = {
      prepare: () => ({
        bind: (...v: unknown[]) => ({ run: async () => void rows.push(v) }),
      }),
    }
    const { res, calls } = await call(
      OWNER,
      `/api/accounts/cqrs00/boxes/cqrs00/users/${USER}`,
      'DELETE',
      undefined,
      { ...env(), CHECKOUT_DB: db } as unknown as Env
    )
    expect(res.status).toBe(200)
    expect(calls).toEqual([['cqrs00', 'cqrs00', USER, null]])
    expect(rows).toEqual([
      [
        'cqrs00',
        OWNER,
        'box.user.remove',
        `cqrs00/${USER}`,
        expect.any(Number),
      ],
    ])
  })

  it("refuses another account's box, a version 1 box and a bad level", async () => {
    for (const [box, body, status] of [
      ['bzzz00', { level: 'operate' }, 404],
      ['cacme0', { level: 'operate' }, 404],
      ['b4x9tz', { level: 'owner' }, 400],
      ['b4x9tz', { level: 'operate', extra: 1 }, 400],
    ] as const) {
      const { res, calls } = await call(
        OWNER,
        `/api/accounts/cqrs00/boxes/${box}/users/${USER}`,
        'PUT',
        body
      )
      expect(res.status, box).toBe(status)
      expect(calls).toEqual([])
    }
  })

  it('a box is gone for an Admin on its no-access list', async () => {
    const blocked = { b4x9tz: [ADMIN] }
    const { res } = await call(
      ADMIN,
      '/api/accounts/cqrs00/boxes',
      'GET',
      undefined,
      env(),
      blocked
    )
    const { boxes } = (await res.json()) as { boxes: { id: string }[] }
    expect(boxes.map((b) => b.id)).toEqual(['cqrs00'])
    // Every route on that box answers as for a box that is not there.
    for (const [path, method, body] of [
      [
        `/api/accounts/cqrs00/boxes/b4x9tz/users/${ADMIN}`,
        'PUT',
        { level: 'operate' },
      ],
      [`/api/accounts/cqrs00/boxes/b4x9tz/users/${USER}`, 'DELETE', undefined],
      [`/api/accounts/cqrs00/boxes/b4x9tz/blocked/${USER}`, 'PUT', {}],
      [
        `/api/accounts/cqrs00/boxes/b4x9tz/blocked/${ADMIN}`,
        'DELETE',
        undefined,
      ],
    ] as const) {
      const out = await call(ADMIN, path, method, body, env(), blocked)
      expect(out.res.status, `${method} ${path}`).toBe(404)
      expect(out.calls).toEqual([])
    }
  })

  it('an Owner sees every box and its no-access list', async () => {
    const { res } = await call(
      OWNER,
      '/api/accounts/cqrs00/boxes',
      'GET',
      undefined,
      env(),
      { b4x9tz: [ADMIN] }
    )
    const { boxes } = (await res.json()) as {
      boxes: { id: string; blocked?: string[] }[]
    }
    expect(boxes.map((b) => [b.id, b.blocked])).toEqual([
      ['cqrs00', []],
      ['b4x9tz', [ADMIN]],
    ])
  })

  it('a User on a no-access list does not see the box, even if still on its user list', async () => {
    const { res } = await call(
      USER,
      '/api/accounts/cqrs00/boxes',
      'GET',
      undefined,
      env(),
      { cqrs00: [USER] }
    )
    expect(await res.json()).toEqual({ boxes: [] })
  })

  it('an Owner blocks an Admin: off the user list, onto the no-access list, with a job hint', async () => {
    const sent: unknown[] = []
    const { res, calls } = await call(
      OWNER,
      `/api/accounts/cqrs00/boxes/b4x9tz/blocked/${ADMIN}`,
      'PUT',
      {},
      env(sent)
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      box: 'b4x9tz',
      uid: ADMIN,
      blocked: true,
      applied: false,
    })
    expect(calls).toEqual([
      ['cqrs00', 'b4x9tz', ADMIN, null],
      ['group', 'cqrs00', ADMIN, 'boxes/b4x9tz/blocked', true],
    ])
    expect(sent).toEqual([
      expect.objectContaining({ kind: 'box.users', box_id: 'b4x9tz' }),
    ])
  })

  it('an Admin blocks and unblocks a User', async () => {
    const put = await call(
      ADMIN,
      `/api/accounts/cqrs00/boxes/b4x9tz/blocked/${USER}`,
      'PUT',
      {}
    )
    expect(put.res.status).toBe(200)
    const del = await call(
      ADMIN,
      `/api/accounts/cqrs00/boxes/b4x9tz/blocked/${USER}`,
      'DELETE',
      undefined,
      env(),
      { b4x9tz: [USER] }
    )
    expect(del.res.status).toBe(200)
    expect(del.calls).toEqual([
      ['group', 'cqrs00', USER, 'boxes/b4x9tz/blocked', false],
    ])
  })

  it('nobody blocks an Owner; an Admin blocks no Admin, not even themselves; a User blocks no one', async () => {
    for (const [caller, target] of [
      [OWNER, OWNER],
      [ADMIN, OWNER],
      [ADMIN, ADMIN],
      [USER, OTHER],
    ]) {
      const { res, calls } = await call(
        caller,
        `/api/accounts/cqrs00/boxes/b4x9tz/blocked/${target}`,
        'PUT',
        {}
      )
      expect(res.status, `${caller} blocks ${target}`).toBe(403)
      expect(calls).toEqual([])
    }
  })

  it('a block of a person outside the account is 404', async () => {
    const { res, calls } = await call(
      OWNER,
      `/api/accounts/cqrs00/boxes/b4x9tz/blocked/${OUTSIDER}`,
      'PUT',
      {}
    )
    expect(res.status).toBe(404)
    expect(calls).toEqual([])
  })

  it('a blocked person cannot be added to the box user list', async () => {
    const { res, calls } = await call(
      OWNER,
      `/api/accounts/cqrs00/boxes/b4x9tz/users/${USER}`,
      'PUT',
      { level: 'operate' },
      env(),
      { b4x9tz: [USER] }
    )
    expect(res.status).toBe(409)
    expect(calls).toEqual([])
  })

  it('answers 404 not connected until the Keycloak bindings exist', async () => {
    const res = await handleApi(
      new Request(`${ORIGIN}/api/accounts/cqrs00/boxes`),
      env(),
      {
        verify: as(OWNER),
        directory: null,
      }
    )
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not connected' })
  })
})

it('stores a replacement only for the signed-in viewer and a visible account agent', async () => {
  const prefs = new Map<string, string>()
  const e = env()
  e.CLAWS = {
    get: async (k: string) =>
      k === 'claws' ? JSON.stringify(records) : (prefs.get(k) ?? null),
    put: async (k: string, v: string) => {
      prefs.set(k, v)
    },
  } as unknown as KVNamespace
  const { dir } = fakeDir()
  dir.accountsOf = async () => [{ id: 'cqrs00', name: 'Test', role: 'member' }]
  const request = (
    uid: string,
    method: string,
    body?: unknown,
    org = 'cqrs00'
  ) =>
    handleApi(
      new Request(
        ORIGIN +
          (method === 'GET'
            ? '/api/me/claws'
            : '/api/accounts/' + org + '/primary-agent'),
        {
          method,
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
      ),
      e,
      { verify: as(uid), directory: dir }
    )
  const selected = async (uid: string) =>
    (
      (await (await request(uid, 'GET')).json()) as {
        claws: { primary?: boolean; name: string }[]
      }
    ).claws.find((c) => c.primary)?.name
  const choice = { agent: 'cqrs00' }
  expect((await request(USER, 'PUT', choice)).status).toBe(200)
  expect(await selected(USER)).toBe('cqrs00')
  dir.boxUsers = async () => [
    { uid: USER, email: 'one@example.test', level: 'operate' },
    { uid: OTHER, email: 'two@example.test', level: 'operate' },
  ]
  expect(await selected(OTHER)).toBeUndefined()
  expect((await request(USER, 'PUT', { agent: 'b4x9tz' })).status).toBe(200)
  expect(await selected(USER)).toBe('b4x9tz')
  expect((await request(USER, 'PUT', { agent: null })).status).toBe(400)
  expect((await request(USER, 'PUT', { ...choice, uid: OTHER })).status).toBe(
    400
  )
  expect((await request(USER, 'DELETE')).status).toBe(405)
  expect((await request(USER, 'PUT', choice, 'czed00')).status).toBe(404)
  dir.inGroup = async () => true
  expect((await request(USER, 'PUT', choice)).status).toBe(404)
  expect(await selected(USER)).toBeUndefined()
  expect(prefs.size).toBe(1)
})
