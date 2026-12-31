import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Identity } from '../access'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory, Role } from '../keycloak'
import { migratedD1 } from '../pg/d1-migrated'
import { handleRunner } from '../runner'
import { freshSignIn } from './removals'

const OWNER = '11111111-1111-4111-8111-111111111111'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const ORIGIN = 'https://platform.example'
const ORDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

const records = [
  {
    name: 'cqrs00',
    account: 'cqrs00',
    label: 'Quarry',
    hostname: 'cqrs00.arcforge.space',
  },
  {
    name: 'bhand0',
    account: 'cqrs00',
    label: 'By hand',
    hostname: 'bhand0.arcforge.space',
  },
]

let fixture: Awaited<ReturnType<typeof migratedD1>>
let db: D1Database & { resetTestData?: () => Promise<void> }

beforeAll(async () => {
  fixture = await migratedD1('removals-d1')
  db = fixture.d1
}, 60000)
afterAll(async () => {
  await fixture?.dispose()
})
beforeEach(async () => {
  if (db.resetTestData) {
    await db.resetTestData()
  } else {
    await db.prepare('DELETE FROM box_archives').run()
  }
  await db.batch([
    db.prepare('DELETE FROM account_audit'),
    db.prepare('DELETE FROM box_removals'),
    db.prepare('DELETE FROM runner_orders'),
    db.prepare('DELETE FROM stripe_events'),
    db.prepare('DELETE FROM checkout_orders'),
    db.prepare(
      `INSERT INTO checkout_orders (id, capability_hash, sku, price_id, created_at, origin, session_id, account_id, created_by, agent_name, paid_at)
       VALUES ('${ORDER}', 'h', 'team', 'price_1', 1, 'console', 'cs_1', 'cqrs00', '${OWNER}', 'Quarry', 2)`
    ),
    db.prepare(
      `INSERT INTO stripe_events (event_id, order_id, subscription_id, received_at) VALUES ('evt_1', '${ORDER}', 'sub_12345678', 3)`
    ),
    db.prepare(
      `INSERT INTO runner_orders (order_id, state, stage, box_id, updated_at) VALUES ('${ORDER}', 'built', 9, 'cqrs00', 4)`
    ),
  ])
})

const roles: Record<string, Role> = { [OWNER]: 'owner', [ADMIN]: 'admin' }
const dir = {
  roleOf: async (account: string, uid: string) =>
    account === 'cqrs00' ? (roles[uid] ?? null) : null,
  inGroup: async () => false,
  accountsOf: async (uid: string) =>
    roles[uid] ? [{ id: 'cqrs00', name: 'Quarry', role: roles[uid] }] : [],
} as unknown as AccountsDirectory

const env = (): Env =>
  ({
    ASSETS: {} as Fetcher,
    CLAWS: {
      get: async () => JSON.stringify(records),
    } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_SIGNIN: 'on',
    KEYCLOAK_ISSUER: 'https://accounts.example/realms/arcforge',
    KEYCLOAK_CLIENT_SECRET: 'fixture-secret',
    BOX_REMOVALS: 'on',
    CONSOLE_ORIGIN: ORIGIN,
    CHECKOUT_DB: db,
    RUNNER_ACCESS_AUD: 'runner-aud',
    RUNNER_CLIENT_ID: 'runner.access',
  }) as unknown as Env

const person = (uid: string, authAgo = 60): Identity => ({
  email: 'x@quarry.example',
  name: 'x',
  uid,
  orgs: ['cqrs00'],
  authTime: Math.floor(Date.now() / 1000) - authAgo,
})

// Test verifier injection observes the normal audience, never Staff high.
let audiences: string[] = []
const call = (
  method: string,
  path: string,
  who: Identity,
  body?: unknown,
  e: Env = env()
) => {
  const text = body === undefined ? undefined : JSON.stringify(body)
  return handleApi(
    new Request(`${ORIGIN}${path}`, {
      method,
      body: text,
      headers: text
        ? {
            origin: ORIGIN,
            'content-type': 'application/json',
            'content-length': String(text.length),
          }
        : {},
    }),
    e,
    {
      verify: async (_req, opts) => {
        audiences.push(opts.audience)
        return { ...who }
      },
      directory: dir,
    }
  )
}
const ask = (who: Identity, confirm: unknown = 'cqrs00', box = 'cqrs00') =>
  call('POST', `/api/high/claws/${box}/removal`, who, { confirm })

const rows = async () =>
  (
    await db
      .prepare('SELECT box_id, order_id, state, requested_by FROM box_removals')
      .all()
  ).results

describe('freshSignIn', () => {
  it('takes a sign-in less than 10 minutes old, with any factor', () => {
    const now = Date.now()
    const at = (ago: number) => Math.floor(now / 1000) - ago
    expect(freshSignIn({ authTime: at(30) }, now)).toBe(true)
    expect(freshSignIn({ authTime: at(9 * 60) }, now)).toBe(true)
    expect(freshSignIn({ authTime: at(11 * 60) }, now)).toBe(false)
    expect(freshSignIn({}, now)).toBe(false)
  })
})

describe('POST /api/high/claws/:box/removal', () => {
  beforeEach(() => {
    audiences = []
  })

  it('records an Owner delete of a paid box after a fresh sign-in', async () => {
    const res = await ask(person(OWNER))
    expect(res.status).toBe(202)
    expect(await res.json()).toMatchObject({
      removal: { state: 'requested', stage: 0 },
    })
    expect(audiences).toEqual(['aud'])
    expect(await rows()).toEqual([
      {
        box_id: 'cqrs00',
        order_id: ORDER,
        state: 'requested',
        requested_by: OWNER,
      },
    ])
    const logged = await db
      .prepare('SELECT action, target FROM account_audit')
      .all()
    expect(logged.results).toEqual([{ action: 'box.remove', target: 'cqrs00' }])
  })

  it('asks for a new sign-in when the last one is old', async () => {
    const res = await ask(person(OWNER, 20 * 60))
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ reason: 'fresh' })
    expect(await rows()).toEqual([])
  })

  it('refuses an Admin: only the Owner deletes a box', async () => {
    const res = await ask(person(ADMIN))
    expect(res.status).toBe(403)
    expect(await rows()).toEqual([])
  })

  it('refuses a wrong typed name', async () => {
    for (const confirm of ['Quarry', 'CQRS00', ' cqrs00', null]) {
      const res = await ask(person(OWNER), confirm)
      expect(res.status).toBe(400)
    }
    expect(await rows()).toEqual([])
  })

  it('refuses a box that no paid order built', async () => {
    const res = await ask(person(OWNER), 'bhand0', 'bhand0')
    expect(res.status).toBe(409)
    expect(await rows()).toEqual([])
  })

  it('takes one delete for a box', async () => {
    expect((await ask(person(OWNER))).status).toBe(202)
    const again = await ask(person(OWNER))
    expect(again.status).toBe(409)
    expect((await rows()).length).toBe(1)
  })

  it('is not there on the console path without the fresh sign-in', async () => {
    const res = await call('POST', '/api/claws/cqrs00/removal', person(OWNER), {
      confirm: 'cqrs00',
    })
    expect(res.status).toBe(405)
    expect(await rows()).toEqual([])
  })
})

describe('GET /api/high/ready', () => {
  // With the console's own sign-in on (signin.ts).
  const signIn = {
    ...env(),
    CONSOLE_SIGNIN: 'on',
    KEYCLOAK_ISSUER: 'https://accounts.example/realms/arcforge',
    KEYCLOAK_CLIENT_SECRET: 'fixture-secret',
  } as Env
  const ready = (to: string, who: Identity, e = signIn) =>
    call('GET', `/api/high/ready?to=${to}`, who, undefined, e)

  it('goes back to the page after a fresh sign-in, else to a fresh sign-in first', async () => {
    const fresh = await ready('/claws', person(OWNER))
    expect(fresh.status).toBe(302)
    expect(fresh.headers.get('location')).toBe('/claws')

    const old = await ready('/claws', person(OWNER, 20 * 60))
    const to = new URL(old.headers.get('location')!, ORIGIN)
    expect(to.pathname).toBe('/auth/sign-in')
    expect(to.searchParams.get('fresh')).toBe('1')
    expect(to.searchParams.get('to')).toBe('/api/high/ready?to=%2Fclaws')

    const away = await ready('//evil.example', person(OWNER))
    expect(away.headers.get('location')).toBe('/')
  })

  it('closes legacy deletion instead of using Staff-only factors', async () => {
    const legacy = { ...env(), CONSOLE_SIGNIN: undefined }
    const res = await ready('/claws', person(OWNER, 20 * 60), legacy)
    expect(res.status).toBe(404)
    expect(
      (
        await call(
          'POST',
          '/api/high/claws/cqrs00/removal',
          person(OWNER),
          { confirm: 'cqrs00' },
          legacy
        )
      ).status
    ).toBe(404)
    expect(await rows()).toEqual([])
  })
})

describe('closed', () => {
  it('answers 404 until box_removals is on', async () => {
    const res = await handleApi(
      new Request(`${ORIGIN}/api/claws/cqrs00/removal`),
      { ...env(), BOX_REMOVALS: undefined },
      { verify: async () => person(OWNER), directory: dir }
    )
    expect(res.status).toBe(404)
  })
})

describe('GET /api/claws/:box/removal', () => {
  it('shows the box delete state to the people on the account', async () => {
    const none = await call('GET', '/api/claws/cqrs00/removal', person(ADMIN))
    expect(await none.json()).toEqual({ removal: null })
    await ask(person(OWNER))
    const res = await call('GET', '/api/claws/cqrs00/removal', person(ADMIN))
    expect(await res.json()).toMatchObject({
      removal: { state: 'requested', stage: 0 },
    })
  })
})

describe('runner removals API', () => {
  const runner = (method: string, path: string, body?: unknown) => {
    const text = body === undefined ? undefined : JSON.stringify(body)
    return handleRunner(
      new Request(`${ORIGIN}${path}`, {
        method,
        body: text,
        headers: text
          ? {
              'content-type': 'application/json',
              'content-length': String(text.length),
            }
          : {},
      }),
      env(),
      { verify: async () => undefined as never }
    )
  }

  it('lists the asks with their subscription and records each move', async () => {
    await ask(person(OWNER))
    const list = (await (
      await runner('GET', '/api/runner/removals')
    ).json()) as {
      removals: { removal_id: string; subscription_id: string }[]
    }
    expect(list.removals).toMatchObject([
      {
        account_id: 'cqrs00',
        box_id: 'cqrs00',
        order_id: ORDER,
        sku: 'team',
        subscription_id: 'sub_12345678',
        requested_by: OWNER,
        state: 'requested',
      },
    ])
    const id = list.removals[0].removal_id
    const post = (state: string, stage = 1) =>
      runner('POST', `/api/runner/removals/${id}`, { state, stage })
    expect((await post('removing')).status).toBe(200)
    expect((await post('removed', 9)).status).toBe(200)
    // A removed box stays removed.
    expect((await post('removing')).status).toBe(409)
    expect(
      (
        (await (await runner('GET', '/api/runner/removals')).json()) as {
          removals: unknown[]
        }
      ).removals
    ).toEqual([])
  })
})

describe('archive and unarchive', () => {
  beforeEach(async () => {
    await db.prepare("UPDATE checkout_orders SET sku = 'team-server'").run()
  })
  const archiveEnv = () => ({ ...env(), BOX_ARCHIVE_IDS: 'cqrs00' })
  it('uses the named agent’s fresh sign-in while Access stays in front of the console', async () => {
    const access = {
      ...archiveEnv(),
      CONSOLE_SIGNIN: undefined,
    }
    const who = person(OWNER)
    const ready = '/api/high/claws/cqrs00/archive-ready'
    const response = await call('GET', ready, who, undefined, access)
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe(
      '/auth/sign-in?archive=cqrs00&fresh=1&to=%2Fagents'
    )
    expect(
      (await call('GET', ready, person(ADMIN), undefined, access)).status
    ).toBe(403)
    expect(
      (
        await call(
          'GET',
          ready.replace('cqrs00', 'bhand0'),
          who,
          undefined,
          access
        )
      ).status
    ).toBe(404)
    expect(
      (await call('GET', '/api/high/ready', who, undefined, access)).status
    ).toBe(404)
    // An Access destination also matches its descendants. The Worker
    // must reject those and any non-Archive action under the same prefix.
    for (const path of ['archive/extra', 'archive-ready/extra', 'removal']) {
      expect(
        (
          await call(
            'POST',
            `/api/high/claws/cqrs00/${path}`,
            who,
            { confirm: 'cqrs00' },
            access
          )
        ).status
      ).toBe(404)
    }
    expect(
      (
        await call(
          'POST',
          '/api/high/claws/cqrs00/archive',
          who,
          { confirm: 'cqrs00' },
          access
        )
      ).status
    ).toBe(401)
    expect(await read()).toBeNull()
    expect((await archiveAsk('archive')).status).toBe(202)
    const pilotClosed = { ...access, BOX_ARCHIVE_IDS: undefined }
    expect((await call('GET', ready, who, undefined, pilotClosed)).status).toBe(
      302
    )
  })
  const archiveAsk = (verb: string, who = person(OWNER), confirm = 'cqrs00') =>
    call(
      'POST',
      `/api/high/claws/cqrs00/${verb}`,
      who,
      { confirm },
      archiveEnv()
    )
  const read = () =>
    db
      .prepare(
        'SELECT id, state, backup_key FROM box_archives WHERE box_id = ?'
      )
      .bind('cqrs00')
      .first<{ id: string; state: string; backup_key: string | null }>()
  const runnerArchive = (id: string, body: unknown) => {
    const text = JSON.stringify(body)
    return handleRunner(
      new Request(`${ORIGIN}/api/runner/archives/${id}`, {
        method: 'POST',
        body: text,
        headers: {
          'content-type': 'application/json',
          'content-length': String(text.length),
        },
      }),
      archiveEnv(),
      { verify: async () => undefined as never }
    )
  }
  const point = '20261117T060000Z-a1b2c3d4.tar.gz'
  const server = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const sha256 = 'a'.repeat(64)

  it('requires the owner, a fresh sign-in and the exact agent ID', async () => {
    expect((await archiveAsk('archive', person(ADMIN))).status).toBe(403)
    expect((await archiveAsk('archive', person(OWNER, 610))).status).toBe(401)
    expect((await archiveAsk('archive', person(OWNER), 'another')).status).toBe(
      400
    )
    expect(await read()).toBeNull()
    expect((await archiveAsk('archive')).status).toBe(202)
    expect((await archiveAsk('archive')).status).toBe(409)
    // A separate delete request cannot race past a queued archive.
    expect((await ask(person(OWNER))).status).toBe(409)
  })

  it('keeps one pinned backup through every provider transition and a restore retry', async () => {
    expect((await archiveAsk('archive')).status).toBe(202)
    const { id } = (await read())!
    const report = (from: string, effect: string, other = {}) =>
      runnerArchive(id, { from, effect, ...other })
    expect((await report('requested', 'archived', { point })).status).toBe(409)
    expect(
      (
        await report('requested', 'verified', {
          point: 'latest',
          source_server_id: server,
        })
      ).status
    ).toBe(400)
    expect(
      (
        await report('requested', 'verified', {
          point,
          sha256,
          source_server_id: server,
        })
      ).status
    ).toBe(200)
    expect((await report('verified', 'archived', { point })).status).toBe(200)
    expect((await report('archived', 'restoring', { point })).status).toBe(409)
    expect((await archiveAsk('unarchive')).status).toBe(202)
    expect((await report('archived', 'restoring', { point })).status).toBe(200)
    expect((await report('restoring', 'blocked')).status).toBe(200)
    expect((await archiveAsk('unarchive')).status).toBe(202)
    expect(
      (await report('restoring', 'restored', { point: 'latest' })).status
    ).toBe(409)
    expect((await report('restoring', 'restored', { point })).status).toBe(200)
    expect(await read()).toEqual({ id, state: 'restored', backup_key: point })
  })

  it('lets the Owner cancel before compute removal and archive again', async () => {
    expect((await archiveAsk('archive')).status).toBe(202)
    const { id } = (await read())!
    expect((await archiveAsk('cancel-archive')).status).toBe(202)
    expect(
      (await runnerArchive(id, { from: 'requested', effect: 'blocked' })).status
    ).toBe(409)
    expect(
      (await runnerArchive(id, { from: 'requested', effect: 'cancelled' }))
        .status
    ).toBe(200)
    expect((await archiveAsk('archive')).status).toBe(202)
  })
})
