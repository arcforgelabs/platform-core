import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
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
import { AccessError, verifyService } from './access'
import { installation } from './installation'
import { handleRunner, type RunnerEnv } from './runner'

const ORIGIN = 'https://platform.example'
const ORDER = '0f1e2d3c-4b5a-4968-8776-655443322110'
const UNPAID = '11111111-2222-4333-8444-555555555555'
const BUYER = '22222222-2222-4222-8222-222222222222'

let mf: Miniflare
let db: D1Database

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'runner-d1',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { CHECKOUT_DB: 'runner' },
        },
      ],
    })
  )
  db = (await mf.getD1Database(
    'CHECKOUT_DB',
    'runner-d1'
  )) as unknown as D1Database
  for (const file of [
    '0001_checkout.sql',
    '0002_order_account.sql',
    '0008_embedded_checkout.sql',
    '0003_account_audit.sql',
    '0005_order_runner.sql',
    '0010_box_backups.sql',
    '0011_box_update_jobs.sql',
    '0012_box_imports.sql',
    '0013_box_support_jobs.sql',
    '0018_runner_progress.sql',
    '0024_box_removals.sql',
  ]) {
    const sql = readFileSync(`worker/migrations/${file}`, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    await db.batch(
      sql
        .split(/;(?!\s*END;)/)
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
    db.prepare('DELETE FROM account_audit'),
    db.prepare('DELETE FROM box_removals'),
    db.prepare('DELETE FROM runner_orders'),
    db.prepare('DELETE FROM runner_halt'),
    db.prepare('DELETE FROM stripe_events'),
    db.prepare('DELETE FROM checkout_orders'),
  ])
  const insert = db.prepare(
    `INSERT INTO checkout_orders (id, capability_hash, sku, price_id, created_at, origin,
       account_id, created_by, agent_name, paid_at)
     VALUES (?, 'h', 'personal', 'price_1', 1, ?, ?, ?, 'Quarry', ?)`
  )
  await db.batch([
    insert.bind(ORDER, ORIGIN, 'cqrs00', BUYER, 100),
    insert.bind(UNPAID, ORIGIN, 'cqrs00', BUYER, null),
    db
      .prepare(
        `INSERT INTO stripe_events (event_id, order_id, subscription_id, received_at)
         VALUES ('evt_1', ?, 'sub_1', 100)`
      )
      .bind(ORDER),
  ])
})

const env = (over: Partial<RunnerEnv> = {}): RunnerEnv => ({
  ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
  RUNNER_ACCESS_AUD: 'runner-aud',
  RUNNER_CLIENT_ID: 'runner.access',
  CHECKOUT_DB: db,
  ...over,
})

const ok = async () => {}
const call = (
  path: string,
  method = 'GET',
  body?: unknown,
  e = env(),
  verify: typeof verifyService = ok
) => {
  const init: RequestInit = { method }
  if (body !== undefined) {
    const text = JSON.stringify(body)
    init.body = text
    init.headers = {
      'content-type': 'application/json',
      'content-length': String(text.length),
    }
  }
  return handleRunner(new Request(`${ORIGIN}${path}`, init), e, { verify })
}

describe(`historical ${installation.staffAccount} support receipt`, () => {
  const path = '/api/runner/support-receipt-1534'
  const first = Date.parse('2026-11-19T00:00:00Z')
  const last = Date.parse('2026-11-19T11:59:07.999Z')

  async function seed(
    id: string,
    at: number,
    account = installation.staffAccount,
    box = installation.staffAccount,
    kind = 'support',
    action = 'support.grant',
    auditAt = at
  ) {
    await db.batch([
      db
        .prepare(
          `INSERT INTO backup_requests
         (id, account_id, box_id, kind, state, requested_by, requested_at, updated_at, report)
         VALUES (?, ?, ?, ?, 'done', ?, ?, ?, 'private report')`
        )
        .bind(id, account, box, kind, BUYER, at, last + 1000),
      db
        .prepare(
          `INSERT INTO account_audit (account_id, actor_uid, action, target, at)
         VALUES (?, ?, ?, ?, ?)`
        )
        .bind(account, BUYER, action, box, auditAt),
    ])
  }

  it('returns only metadata for the fixed job and accepts a matching UUID', async () => {
    await seed(ORDER, last)
    const expected = {
      lookup: 'matched',
      request: {
        request_id: ORDER,
        box_id: installation.staffAccount,
        kind: 'support',
        state: 'done',
        requested_at: last,
        updated_at: last + 1000,
      },
    }
    expect(await (await call(path)).json()).toEqual({
      ...expected,
      lookup: 'candidate',
    })
    expect(await (await call(`${path}/${ORDER}`)).json()).toEqual(expected)
    expect(await (await call(`${path}/${UNPAID}`)).json()).toEqual({
      lookup: 'not_found',
    })
  })

  it.each([
    [
      first - 1,
      installation.staffAccount,
      installation.staffAccount,
      'support',
    ],
    [last + 1, installation.staffAccount, installation.staffAccount, 'support'],
    [first, 'cqrs00', installation.staffAccount, 'support'],
    [first, installation.staffAccount, 'cqrs00', 'support'],
    [first, installation.staffAccount, installation.staffAccount, 'now'],
  ])(
    'refuses a row outside the fixed scope (%s %s %s %s)',
    async (at, account, box, kind) => {
      await seed(ORDER, at, account, box, kind)
      expect(await (await call(path)).json()).toEqual({ lookup: 'not_found' })
      expect(await (await call(`${path}/${ORDER}`)).json()).toEqual({
        lookup: 'not_found',
      })
    }
  )

  it('refuses ambiguity without a retained UUID and never selects newest', async () => {
    await seed(ORDER, first)
    await seed(UNPAID, last)
    expect(await (await call(path)).json()).toEqual({ lookup: 'ambiguous' })
    const answer = await (await call(`${path}/${ORDER}`)).json()
    expect(answer).toMatchObject({
      lookup: 'matched',
      request: { request_id: ORDER },
    })
  })

  it('refuses an end event, a time mismatch, and colliding audit evidence', async () => {
    await seed(
      ORDER,
      first,
      installation.staffAccount,
      installation.staffAccount,
      'support',
      'support.end'
    )
    await seed(
      UNPAID,
      last,
      installation.staffAccount,
      installation.staffAccount,
      'support',
      'support.grant',
      last - 1
    )
    for (const id of [ORDER, UNPAID]) {
      expect(await (await call(`${path}/${id}`)).json()).toEqual({
        lookup: 'unconfirmed_grant',
      })
    }
    await db
      .prepare(
        `INSERT INTO account_audit (account_id, actor_uid, action, target, at)
        VALUES ('${installation.staffAccount}', ?, 'support.grant', '${installation.staffAccount}', ?)`
      )
      .bind(BUYER, first)
      .run()
    expect(await (await call(`${path}/${ORDER}`)).json()).toEqual({
      lookup: 'unconfirmed_grant',
    })
  })

  it('refuses writes, caller filters, malformed IDs and unverified clients', async () => {
    for (const p of [path, `${path}/${ORDER}`]) {
      for (const method of ['PUT', 'POST', 'PATCH', 'DELETE']) {
        expect((await call(p, method)).status).toBe(405)
      }
    }
    expect(
      (await call(`${path}?box=${installation.staffAccount}`)).status
    ).toBe(400)
    expect((await call(`${path}/not-a-uuid`)).status).toBe(404)
    const reject = async () => {
      throw new AccessError('bad runner identity')
    }
    expect((await call(path, 'GET', undefined, env(), reject)).status).toBe(403)
    expect(await (await call(path)).json()).toEqual({ lookup: 'not_found' })
    expect(
      await db.prepare('SELECT COUNT(*) AS n FROM account_audit').first('n')
    ).toBe(0)
  })
})

describe('runner API access', () => {
  it('answers 404 until the runner app, its token and the order table exist', async () => {
    for (const over of [
      { RUNNER_ACCESS_AUD: undefined },
      { RUNNER_CLIENT_ID: undefined },
      { CHECKOUT_DB: undefined },
    ]) {
      const res = await call('/api/runner/orders', 'GET', undefined, env(over))
      expect(res.status).toBe(404)
    }
  })

  it('refuses a request without the runner token', async () => {
    const refuse = async () => {
      throw new AccessError('no')
    }
    const res = await call(
      '/api/runner/orders',
      'GET',
      undefined,
      env(),
      refuse
    )
    expect(res.status).toBe(403)
  })

  it('verifyService lets in only the named service token on the runner audience', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256')
    const keys = createLocalJWKSet({
      keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }],
    })
    const teamDomain = 'https://team.cloudflareaccess.com'
    const sign = (claims: Record<string, unknown>, aud = 'runner-aud') =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(teamDomain)
        .setAudience(aud)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)
    const check = async (token: string) =>
      verifyService(
        new Request(ORIGIN, { headers: { 'cf-access-jwt-assertion': token } }),
        { teamDomain, audience: 'runner-aud', clientId: 'runner.access', keys }
      )
    await expect(
      check(await sign({ common_name: 'runner.access' }))
    ).resolves.toBeUndefined()
    for (const token of [
      await sign({ common_name: 'other.access' }),
      await sign({ common_name: 'runner.access' }, 'console-aud'),
      // A person's sign-in on the runner app is not the runner.
      await sign({ common_name: 'runner.access', email: 'a@b.example' }),
    ])
      await expect(check(token)).rejects.toBeInstanceOf(AccessError)
    const preview = '/api/runner/staff-preview/' + ORDER
    const build = '/api/runner/staff-box-builds/' + ORDER
    const previewToken = await sign(
      { common_name: 'preview.access' },
      'preview-aud'
    )
    const verify = (
      request: Request,
      options: Parameters<typeof verifyService>[1]
    ) => verifyService(request, { ...options, keys })
    const dispatch = async (
      path: string,
      method: string,
      token = previewToken,
      over: Partial<RunnerEnv> = {}
    ) =>
      (
        await handleRunner(
          new Request(ORIGIN + path, {
            method,
            headers: {
              'cf-access-jwt-assertion': token,
              'X-Staff-Build-Account': 'cqrs00',
            },
          }),
          env({
            STAFF_PREVIEW_ACCESS_AUD: 'preview-aud',
            STAFF_PREVIEW_CLIENT_ID: 'preview.access',
            ...over,
          }),
          { verify }
        )
      ).status
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      expect(await dispatch(preview, method)).toBe(405)
    }
    expect(await dispatch(build, 'POST')).toBe(403)
    expect(await dispatch('/api/runner/orders', 'GET')).toBe(403)
    expect(await dispatch(preview + '/extra', 'GET')).toBe(403)
    expect(
      await dispatch(
        preview,
        'GET',
        await sign({ common_name: 'runner.access' }, 'preview-aud')
      )
    ).toBe(403)
    expect(
      await dispatch(
        preview,
        'GET',
        await sign({ common_name: 'preview.access' })
      )
    ).toBe(403)
    expect(
      await dispatch(build, 'GET', await sign({ common_name: 'runner.access' }))
    ).toBe(405)
    expect(
      await dispatch(preview, 'POST', previewToken, {
        STAFF_PREVIEW_CLIENT_ID: 'runner.access',
      })
    ).toBe(404)
    expect(
      await dispatch(preview, 'POST', previewToken, {
        STAFF_PREVIEW_ACCESS_AUD: undefined,
      })
    ).toBe(404)
    // A service token with an empty email claim is still the runner.
    await expect(
      check(await sign({ common_name: 'runner.access', email: '' }))
    ).resolves.toBeUndefined()
  })
})

describe('runner orders', () => {
  it('projects a prepaid test receipt without a subscription', async () => {
    const id = '33333333-3333-4333-8333-333333333333'
    await db
      .prepare(
        "INSERT INTO checkout_orders(id,capability_hash,sku,price_id,created_at,origin,account_id,created_by,agent_name,paid_at,request_livemode) VALUES (?,'h','personal','price_2',1,'prepaid-sandbox','cqrs00',?,'Beacon',200,0)"
      )
      .bind(id, BUYER)
      .run()
    const result = (await (await call('/api/runner/orders')).json()) as {
      orders: Record<string, unknown>[]
    }
    expect(result.orders[0].subscription_id).toBe('sub_1')
    expect(result.orders[1]).toMatchObject({
      order_id: id,
      sandbox: true,
      funding: 'prepaid',
    })
    expect(result.orders[1]).not.toHaveProperty('subscription_id')
  })
  it('lists paid orders with an account, oldest first, never an unpaid one', async () => {
    const res = await call('/api/runner/orders')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      orders: [
        {
          order_id: ORDER,
          account_id: 'cqrs00',
          buyer_uid: BUYER,
          sku: 'personal',
          agent_name: 'Quarry',
          paid_at: 100,
          subscription_id: 'sub_1',
          runner: null,
          progress: null,
        },
      ],
      halt: null,
      halted: 0,
    })
  })

  it('lists a staff adoption with no buyer yet, and no other order without one', async () => {
    const ADOPTED = '33333333-3333-4333-8333-333333333333'
    const STRAY = '44444444-4444-4444-8444-444444444444'
    const insert = db.prepare(
      `INSERT INTO checkout_orders (id, capability_hash, sku, price_id, created_at, origin,
         account_id, created_by, agent_name, paid_at)
       VALUES (?, 'h', 'team', 'price_1', 1, ?, 'c7k2mq', NULL, 'Reef', ?)`
    )
    await db.batch([
      insert.bind(ADOPTED, 'staff-adoption', 200),
      insert.bind(STRAY, ORIGIN, 300),
    ])
    const list = (await (await call('/api/runner/orders')).json()) as {
      orders: { order_id: string; buyer_uid: string | null }[]
    }
    expect(list.orders.map((o) => [o.order_id, o.buyer_uid])).toEqual([
      [ORDER, BUYER],
      [ADOPTED, null],
    ])
    // The runner can report on it and keep its progress, as on any listed order.
    expect(
      (
        await call(`/api/runner/orders/${ADOPTED}`, 'POST', {
          state: 'building',
          stage: 1,
        })
      ).status
    ).toBe(200)
    expect(
      (
        await call(`/api/runner/orders/${STRAY}`, 'POST', {
          state: 'building',
          stage: 1,
        })
      ).status
    ).toBe(404)
  })

  it('only checks the assigned box during installation and fails closed without Grafana', async () => {
    const url = `/api/runner/orders/${ORDER}`
    expect((await call(url + '/health')).status).toBe(404)
    expect(
      (
        await call(url, 'POST', {
          state: 'building',
          stage: 8,
          box_id: 'cqrs00',
        })
      ).status
    ).toBe(200)
    expect(await (await call(url + '/health')).json()).toEqual({
      box_id: 'cqrs00',
      checked_at: null,
    })
    expect((await call(url + '/health', 'POST')).status).toBe(405)
  })

  it('records each stage, then a built order leaves the list and stays built', async () => {
    const step = (body: unknown) =>
      call(`/api/runner/orders/${ORDER}`, 'POST', body)
    expect((await step({ state: 'building', stage: 3 })).status).toBe(200)
    let list = (await (await call('/api/runner/orders')).json()) as {
      orders: { runner: unknown }[]
    }
    expect(list.orders[0].runner).toEqual({
      state: 'building',
      stage: 3,
      box_id: null,
    })
    expect(
      (await step({ state: 'building', stage: 4, box_id: 'cqrs00' })).status
    ).toBe(200)
    // Another box for the same order is refused.
    expect(
      (await step({ state: 'building', stage: 5, box_id: 'b4x9tz' })).status
    ).toBe(409)
    expect(
      (await step({ state: 'built', stage: 9, box_id: 'cqrs00' })).status
    ).toBe(200)
    list = (await (await call('/api/runner/orders')).json()) as {
      orders: { runner: unknown }[]
    }
    expect(list.orders).toEqual([])
    expect((await step({ state: 'halted', stage: 2 })).status).toBe(409)
    // The same built report again (a retry) is fine.
    expect(
      (await step({ state: 'built', stage: 9, box_id: 'cqrs00' })).status
    ).toBe(200)
  })

  it('refuses a bad report and an unpaid or unknown order', async () => {
    const at = `/api/runner/orders/${ORDER}`
    for (const body of [
      { state: 'done', stage: 1 },
      { state: 'building', stage: 10 },
      { state: 'building', stage: 1.5 },
      { state: 'building', stage: 1, box_id: 'not a box' },
      { state: 'built', stage: 9 },
      { state: 'built', stage: 8, box_id: 'cqrs00' },
      { state: 'building', stage: 1, extra: true },
    ])
      expect((await call(at, 'POST', body)).status).toBe(400)
    expect(
      (
        await call(`/api/runner/orders/${UNPAID}`, 'POST', {
          state: 'building',
          stage: 1,
        })
      ).status
    ).toBe(404)
    expect((await call(at, 'PUT', {})).status).toBe(405)
  })

  it('a halted order stays listed with its state, to resume after the latch', async () => {
    await call(`/api/runner/orders/${ORDER}`, 'POST', {
      state: 'halted',
      stage: 4,
    })
    const list = (await (await call('/api/runner/orders')).json()) as {
      orders: { runner: unknown }[]
    }
    expect(list.orders.map((o) => o.runner)).toEqual([
      { state: 'halted', stage: 4, box_id: null },
    ])
  })
})

describe('runner progress: the rebuildable gateway', () => {
  const SIGNED = JSON.stringify({ v: 1, data: { done: [4] }, mac: 'ab' })
  const save = (progress: unknown, id = ORDER) =>
    call(`/api/runner/orders/${id}/progress`, 'POST', { progress })

  it('keeps the signed progress of a started order and gives it back', async () => {
    // Not started yet: no row, nothing to keep.
    expect((await save(SIGNED)).status).toBe(404)
    await call(`/api/runner/orders/${ORDER}`, 'POST', {
      state: 'building',
      stage: 4,
      box_id: 'cqrs00',
    })
    expect((await save(SIGNED)).status).toBe(200)
    const list = (await (await call('/api/runner/orders')).json()) as {
      orders: { progress: unknown }[]
    }
    expect(list.orders[0].progress).toBe(SIGNED)
    const one = await call(`/api/runner/orders/${ORDER}`)
    expect(await one.json()).toEqual({
      order: {
        order_id: ORDER,
        runner: { state: 'building', stage: 4, box_id: 'cqrs00' },
        progress: SIGNED,
      },
    })
    // A built order keeps the progress it had.
    await call(`/api/runner/orders/${ORDER}`, 'POST', {
      state: 'built',
      stage: 9,
      box_id: 'cqrs00',
    })
    expect((await save('{"later":1}')).status).toBe(404)
    const built = (await (
      await call(`/api/runner/orders/${ORDER}`)
    ).json()) as { order: { progress: string } }
    expect(built.order.progress).toBe(SIGNED)
  })

  it('refuses a progress of a wrong form, and an unpaid order', async () => {
    await call(`/api/runner/orders/${ORDER}`, 'POST', {
      state: 'building',
      stage: 1,
    })
    for (const bad of ['', 7, null, { a: 1 }, 'x'.repeat(24 * 1024 + 1)])
      expect((await save(bad)).status).toBe(400)
    expect(
      (
        await call(`/api/runner/orders/${ORDER}/progress`, 'POST', {
          progress: SIGNED,
          extra: 1,
        })
      ).status
    ).toBe(400)
    expect((await save(SIGNED, UNPAID)).status).toBe(404)
    expect((await call(`/api/runner/orders/${UNPAID}`)).status).toBe(404)
    expect((await call(`/api/runner/orders/${ORDER}/progress`)).status).toBe(
      405
    )
  })

  it('keeps the first halt latch and clears it only for the same tag', async () => {
    const halt = (tag: unknown, clear = false) =>
      call(`/api/runner/halt${clear ? '/clear' : ''}`, 'POST', { tag })
    await halt('orders')
    await halt('manual') // a newer stop does not replace the first
    await call(`/api/runner/orders/${ORDER}`, 'POST', {
      state: 'halted',
      stage: 4,
    })
    let list = (await (await call('/api/runner/orders')).json()) as {
      halt: string | null
      halted: number
    }
    expect([list.halt, list.halted]).toEqual(['orders', 1])
    expect(await (await halt('manual', true)).json()).toEqual({
      halt: 'orders',
      halted: 1,
    })
    await halt('orders', true)
    list = (await (await call('/api/runner/orders')).json()) as {
      halt: string | null
      halted: number
    }
    expect(list.halt).toBeNull()
    for (const bad of ['', 'all', 1, null])
      expect((await halt(bad)).status).toBe(400)
    expect((await call('/api/runner/halt')).status).toBe(405)
  })
})

it('keeps a prepaid review pending for 30 full days and acknowledges only the due removal', async () => {
  const trial = '66666666-6666-4666-8666-666666666666'
  const rid = '77777777-7777-4777-8777-777777777777'
  const removed = Date.now() - 30 * 86400000
  await db
    .prepare(
      `INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin,account_id,created_by,agent_name,paid_at,request_livemode) VALUES (?, 'h', 'personal','price_1',1,'prepaid-sandbox','${installation.trialAccount}',?,'Trial',100,0)`
    )
    .bind(trial, BUYER)
    .run()
  await db
    .prepare(
      `INSERT INTO box_removals(id,account_id,box_id,order_id,state,stage,requested_by,requested_at,updated_at) VALUES (?,'${installation.trialAccount}','b4x9tz',?,'removed',8,?,1,?)`
    )
    .bind(rid, trial, BUYER, removed)
    .run()
  const reviews = async () =>
    (
      (await (await call('/api/runner/removals?reviews=due')).json()) as {
        reviews: unknown[]
      }
    ).reviews
  const acknowledge = () =>
    call('/api/runner/removals/' + rid, 'POST', { state: 'removed', stage: 9 })
  const clock = vi
    .spyOn(Date, 'now')
    .mockReturnValue(removed + 30 * 86400000 - 1)
  try {
    expect(await reviews()).toEqual([])
    expect((await acknowledge()).status).toBe(409)
    clock.mockReturnValue(removed + 30 * 86400000)
    expect(await reviews()).toEqual([
      {
        removal_id: rid,
        account_id: installation.trialAccount,
        box_id: 'b4x9tz',
        order_id: trial,
        removed_at: removed,
      },
    ])
    expect((await acknowledge()).status).toBe(200)
    expect(await reviews()).toEqual([])
    expect(
      await db
        .prepare('SELECT stage,updated_at FROM box_removals WHERE id=?')
        .bind(rid)
        .first()
    ).toEqual({ stage: 9, updated_at: removed })
  } finally {
    clock.mockRestore()
  }
})

it('fences one failed Target 2 dispatch against replay, progress and late assignment', async () => {
  const id = '66666666-6666-4666-8666-666666666666'
  const hold = '77777777-7777-4777-8777-777777777777'
  const candidate = 'a'.repeat(40)
  const expires = Date.now() + 3000000
  const pin = {
    account: installation.trialAccount,
    uid: BUYER,
    order: id,
    price: 'price_1',
    usageProduct: UNPAID,
    stripeAccount: 'acct_trial',
    hourlyE8: 100,
    holdE8: 200,
    start: expires - 3600000,
    expires,
    candidate,
  }
  const trial = env({
    PAYG_TEST_DB: {} as D1Database,
    PAYG_TEST_SETTINGS: JSON.stringify(pin),
  })
  const endpoint = '/api/runner/orders/' + id
  const data = {
    order: {
      order_id: id,
      account_id: installation.trialAccount,
      buyer_uid: BUYER,
      livemode: false,
      sku: 'personal',
    },
    box: installation.trialAccount,
    build: 'standard',
    stage: 4,
    cut: candidate,
    test_candidate: candidate,
    trial_hold: hold,
    halted: true,
  }
  const previous = JSON.stringify({ v: 1, data, mac: 'a'.repeat(64) })
  const dispatch = {
    removal_id: hold,
    provider_id: '123',
    retired_commit: 'b'.repeat(40),
  }
  const next = JSON.stringify({
    v: 1,
    data: { ...data, trial_dispatch: dispatch },
    mac: 'b'.repeat(64),
  })
  const request = { previous, next }
  const claim = endpoint + '/trial-claim'
  await db
    .prepare(
      `INSERT INTO checkout_orders(id,capability_hash,sku,price_id,created_at,origin,account_id,created_by,agent_name,paid_at,request_livemode,selection)
    VALUES (?,'h','personal','price_1',1,'prepaid-sandbox','${installation.trialAccount}',?,'Trial',?,0,?)`
    )
    .bind(
      id,
      BUYER,
      expires - 3100000,
      JSON.stringify([
        candidate,
        pin.price,
        pin.usageProduct,
        pin.stripeAccount,
        pin.hourlyE8,
        pin.holdE8,
        expires,
      ])
    )
    .run()
  await db
    .prepare(
      `INSERT INTO runner_orders(order_id,state,stage,box_id,updated_at,progress) VALUES(?,'building',3,'${installation.trialAccount}',?,?)`
    )
    .bind(id, Date.now(), previous)
    .run()
  expect((await call(claim, 'POST', request)).status).toBe(404)
  expect((await call(claim, 'POST', request, trial)).status).toBe(409)
  await db
    .prepare("UPDATE runner_orders SET state='halted' WHERE order_id=?")
    .bind(id)
    .run()
  expect(
    (await call(claim, 'POST', { previous: previous + ' ', next }, trial))
      .status
  ).toBe(409)
  expect(
    (
      await call(
        claim,
        'POST',
        {
          previous,
          next: next.replace(
            installation.trialAccount,
            installation.staffAccount
          ),
        },
        trial
      )
    ).status
  ).toBe(409)
  expect((await call(claim, 'POST', request, trial)).status).toBe(200)
  expect((await call(claim, 'POST', request, trial)).status).toBe(409)
  expect(
    (await call(endpoint + '/progress', 'POST', { progress: previous })).status
  ).toBe(404)
  expect(
    (
      await call(endpoint, 'POST', {
        state: 'built',
        stage: 9,
        box_id: installation.trialAccount,
      })
    ).status
  ).toBe(409)
  const saved = (await (await call(endpoint)).json()) as {
    order: { progress: string }
  }
  expect(saved.order.progress).toBe('target2-claimed:' + next)
})

it('queues the same expired Target 2 box once and keeps the service actor distinct', async () => {
  const order = '66666666-6666-4666-8666-666666666666'
  const removal = '77777777-7777-4777-8777-777777777777'
  const expires = Date.now() - 1000
  const candidate = 'a'.repeat(40)
  const pin = {
    account: installation.trialAccount,
    uid: BUYER,
    order,
    price: 'price_1',
    usageProduct: UNPAID,
    stripeAccount: 'acct_trial',
    hourlyE8: 100,
    holdE8: 200,
    start: expires - 3600000,
    expires,
    candidate,
  }
  const endpoint = '/api/runner/orders/' + order + '/trial-expiry'
  const body = { removal, box: 'b4x9tz', candidate, expires }
  const testEnv = env({
    PAYG_TEST_DB: {} as D1Database,
    PAYG_TEST_SETTINGS: JSON.stringify(pin),
  })
  await db
    .prepare(
      `INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin,account_id,created_by,agent_name,paid_at,request_livemode,selection) VALUES (?, 'h', 'personal','price_1',1,'prepaid-sandbox','${installation.trialAccount}',?,'Trial',?,0,?)`
    )
    .bind(
      order,
      BUYER,
      expires - 10000,
      JSON.stringify([
        candidate,
        pin.price,
        pin.usageProduct,
        pin.stripeAccount,
        pin.hourlyE8,
        pin.holdE8,
        pin.expires,
      ])
    )
    .run()
  await db
    .prepare(
      "INSERT INTO runner_orders(order_id,state,stage,box_id,updated_at) VALUES(?,'building',8,'b4x9tz',?)"
    )
    .bind(order, expires)
    .run()
  expect((await call(endpoint, 'POST', body)).status).toBe(404)
  expect(await (await call(endpoint, 'POST', body, testEnv)).json()).toEqual({
    state: 'not-built',
  })
  await db
    .prepare("UPDATE runner_orders SET state='built',stage=9 WHERE order_id=?")
    .bind(order)
    .run()
  expect(
    (
      await call(
        endpoint,
        'POST',
        { ...body, candidate: 'b'.repeat(40) },
        testEnv
      )
    ).status
  ).toBe(409)
  const later = expires + 100000
  expect(
    (
      await call(
        endpoint,
        'POST',
        { ...body, expires: later },
        {
          ...testEnv,
          PAYG_TEST_SETTINGS: JSON.stringify({
            ...pin,
            expires: later,
            start: later - 3600000,
          }),
        }
      )
    ).status
  ).toBe(409)
  expect(
    await (
      await call(endpoint, 'POST', body, {
        ...testEnv,
        PAYG_TEST_SETTINGS: JSON.stringify({ ...pin, holdE8: 201 }),
      })
    ).json()
  ).toEqual({ state: 'not-built' })
  for (let i = 0; i < 2; i++)
    expect(await (await call(endpoint, 'POST', body, testEnv)).json()).toEqual({
      state: 'recorded',
    })
  expect(
    (await call(endpoint, 'POST', { ...body, removal: UNPAID }, testEnv)).status
  ).toBe(409)
  expect(
    (await db.prepare('SELECT id,requested_by FROM box_removals').all()).results
  ).toEqual([{ id: removal, requested_by: 'target2-expiry' }])
  await db
    .prepare('UPDATE box_removals SET id=?,requested_by=? WHERE id=?')
    .bind(UNPAID, BUYER, removal)
    .run()
  expect(await (await call(endpoint, 'POST', body, testEnv)).json()).toEqual({
    state: 'owner-requested',
  })
  expect(await db.prepare('SELECT id FROM box_removals').first('id')).toBe(
    UNPAID
  )
})
