import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { AccessError } from '../access'
import { d1Data } from '../db'
import { handleApi, type Env } from '../index'
import { installation } from '../installation'
import type { AccountsDirectory } from '../keycloak'
import { migratedD1 } from '../pg/d1-migrated'
import { handleRunner } from '../runner'
import { handleBoxBuildRequests } from './box-build-requests'
import type { RouteContext } from './context'

const path = '/api/staff/box-build-requests'
const listPath = '/api/staff/box-build-requests'
let store: Awaited<ReturnType<typeof migratedD1>>
beforeAll(async () => {
  store = await migratedD1('box-build-requests')
}, 60_000)
afterAll(async () => store?.dispose())
afterEach(() => vi.restoreAllMocks())
const input = {
  id: '99111111-1111-4111-8111-111111111111',
  account: 'cqrs00',
  recipient: '11111111-1111-4111-8111-111111111111',
  agent_name: 'Restore test',
}

function draft({ staff = 'owner', support = false, recipient = 'owner' } = {}) {
  const ctx = {
    url: new URL('https://console.example' + path),
    identity: {
      uid: 'staff-user',
      email: 'staff@example.test',
      name: 'Staff',
      orgs: [],
    },
    staffAccount: installation.staffAccount,
    data: d1Data(store.d1),
    dir: {
      inGroup: vi.fn(() => Promise.resolve(support)),
      roleOf: vi.fn((account: string) =>
        Promise.resolve(
          account === installation.staffAccount ? staff : recipient
        )
      ),
      account: vi.fn(() => Promise.resolve({ id: input.account })),
    },
  }
  const effects = vi.fn(() => {
    throw new Error('Intake must not send outbound requests')
  })
  const queue = { send: vi.fn(), sendBatch: vi.fn() }
  async function submit(
    body: unknown = input,
    url = ctx.url,
    origin = ctx.url.origin,
    stepUpAudience?: string
  ) {
    return handleApi(
      new Request(url, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      {
        ASSETS: {} as Fetcher,
        CLAWS: {} as KVNamespace,
        ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
        ACCESS_AUD: 'staff-aud',
        STEP_UP_AUD: stepUpAudience,
        // Intake works even when the separate high app is not enabled.
        CONSOLE_ORIGIN: ctx.url.origin,
        STAFF_ACCOUNT_ID: ctx.staffAccount,
        CHECKOUT_DB: store.d1,
        PROVISIONING_QUEUE: queue,
      } as unknown as Env,
      {
        verify: async (_request, options) => {
          expect(options.audience).toBe(
            url.pathname.startsWith('/api/staff/high/')
              ? 'step-aud'
              : 'staff-aud'
          )
          return ctx.identity
        },
        directory: ctx.dir as unknown as AccountsDirectory,
        fetcher: effects as unknown as typeof fetch,
      }
    )
  }
  function list() {
    const url = new URL('https://console.example' + listPath)
    return handleBoxBuildRequests(new Request(url), {
      ...ctx,
      url,
    } as unknown as RouteContext)
  }
  return { submit, list, ctx, effects, queue }
}

describe('Staff standard box requests', () => {
  it('records an admin request without fresh-key claims, deduplicates retries and has no build effects', async () => {
    const outbound = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected outbound call'))
    const { submit, list, effects, queue } = draft()
    const responses = await Promise.all([submit(), submit()])
    expect(responses.map((r) => r?.status).sort()).toEqual([200, 201])
    const response = responses[0]
    expect(response?.headers.get('cache-control')).toBe('no-store')
    expect(await response?.json()).toEqual({
      ...input,
      status: 'awaiting_review',
      box_id: null,
      requested_by: 'staff-user',
      requested_at: expect.any(Number),
      plan: 'g6-standard-2',
    })
    expect((await submit({ ...input, agent_name: 'Different' }))?.status).toBe(
      409
    )
    const listing = (await (await list())?.json()) as { requests: unknown[] }
    expect(listing.requests).toEqual([
      expect.objectContaining({ ...input, status: 'awaiting_review' }),
    ])
    expect(outbound).not.toHaveBeenCalled()
    expect(effects).not.toHaveBeenCalled()
    expect(queue.send).not.toHaveBeenCalled()
    expect(queue.sendBatch).not.toHaveBeenCalled()
    for (const table of [
      'checkout_orders',
      'stripe_events',
      'staff_box_build_results',
    ])
      expect(
        await store.d1
          .prepare(`SELECT COUNT(*) AS total FROM ${table}`)
          .first<number>('total')
      ).toBe(0)
  })

  it('limits the runner to one known request and account without binding it', async () => {
    const { submit } = draft()
    const id = crypto.randomUUID()
    expect((await submit({ ...input, id }))?.status).toBe(201)
    const read = (account: string, request = id, denied = false) =>
      handleRunner(
        new Request(
          'https://console.example/api/runner/staff-preview/' + request,
          {
            headers: { 'X-Staff-Build-Account': account },
          }
        ),
        {
          CHECKOUT_DB: store.d1,
          ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
          RUNNER_ACCESS_AUD: 'runner-aud',
          RUNNER_CLIENT_ID: 'runner.access',
          STAFF_PREVIEW_ACCESS_AUD: 'preview-aud',
          STAFF_PREVIEW_CLIENT_ID: 'preview.access',
        },
        {
          verify: async () => {
            if (denied) throw new AccessError('bad identity')
          },
        }
      )
    expect((await read(input.account, id, true)).status).toBe(403)
    expect((await read('c99999')).status).toBe(404)
    expect((await read('')).status).toBe(404)
    expect((await read(input.account, crypto.randomUUID())).status).toBe(404)
    expect((await read(input.account, id + '?list=true')).status).toBe(404)
    const response = await read(input.account)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ ...input, id, box_id: null })
  })

  it('binds just one slot through the runner API and never rolls ready back', async () => {
    const { submit, list } = draft()
    const id = crypto.randomUUID()
    expect((await submit({ ...input, id }))?.status).toBe(201)
    const { account, recipient, agent_name } = input
    const payload = {
      account,
      recipient,
      agent_name,
      box_id: 'b11111',
      status: 'building',
    }
    function report(update: Partial<typeof payload>, denied = false) {
      const body = JSON.stringify({ ...payload, ...update })
      return handleRunner(
        new Request(
          'https://console.example/api/runner/staff-box-builds/' + id,
          {
            method: 'POST',
            body,
            headers: {
              'content-type': 'application/json',
              'content-length': String(body.length),
            },
          }
        ),
        {
          CHECKOUT_DB: store.d1,
          ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
          RUNNER_ACCESS_AUD: 'runner-aud',
          RUNNER_CLIENT_ID: 'runner.access',
        },
        {
          verify: async () => {
            if (denied) throw new AccessError('bad identity')
          },
        }
      )
    }
    expect((await report({}, true)).status).toBe(403)
    expect((await report({ status: 'ready' })).status).toBe(409)
    expect((await report({ account: 'czed00' })).status).toBe(409)
    expect((await report({})).status).toBe(200)
    expect((await report({ box_id: 'b22222' })).status).toBe(409)
    expect((await report({ status: 'needs_attention' })).status).toBe(200)
    expect((await report({ status: 'ready' })).status).toBe(200)
    expect((await report({})).status).toBe(200)
    const listing = (await (await list())?.json()) as { requests: unknown[] }
    expect(listing.requests).toContainEqual(
      expect.objectContaining({ id, status: 'ready', box_id: 'b11111' })
    )
  })

  it.each([
    [{ staff: 'member' }, 404],
    [{ staff: 'member', support: true }, 403],
    [{ staff: 'admin' }, 404],
  ])(
    'denies access before looking up the customer (%j)',
    async (options, status) => {
      const { submit, ctx } = draft(options)
      const id = crypto.randomUUID()
      expect((await submit({ ...input, id })).status).toBe(status)
      expect(
        await store.d1
          .prepare('SELECT id FROM staff_box_build_requests WHERE id = ?')
          .bind(id)
          .first()
      ).toBeNull()
      expect(ctx.dir.account).not.toHaveBeenCalled()
    }
  )

  it('rejects a recipient who is not a current owner', async () => {
    const id = '99222222-2222-4222-8222-222222222222'
    expect(
      (await draft({ recipient: 'member' }).submit({ ...input, id }))?.status
    ).toBe(409)
    expect(
      await store.d1
        .prepare('SELECT id FROM staff_box_build_requests WHERE id = ?')
        .bind(id)
        .first()
    ).toBeNull()
  })

  it.each([
    { plan: 'custom' },
    { slots: ['b11111'] },
    { approved: true },
    { id: 'bad-id' },
    { account: 'bad-account' },
    { recipient: 'bad-owner' },
    { agent_name: '' },
  ])('rejects invalid intake with no record (%j)', async (change) => {
    const id = crypto.randomUUID()
    const body = { ...input, id, ...change }
    expect((await draft().submit(body)).status).toBe(400)
    expect(
      await store.d1
        .prepare('SELECT id FROM staff_box_build_requests WHERE id = ?')
        .bind(id)
        .first()
    ).toBeNull()
  })

  it('does not let another actor claim an existing request ID', async () => {
    const { submit, ctx } = draft()
    const id = crypto.randomUUID()
    expect((await submit({ ...input, id })).status).toBe(201)
    ctx.identity.uid = 'another-staff-user'
    expect((await submit({ ...input, id })).status).toBe(409)
    expect(
      await store.d1
        .prepare(
          'SELECT requested_by FROM staff_box_build_requests WHERE id = ?'
        )
        .bind(id)
        .first('requested_by')
    ).toBe('staff-user')
  })

  it('rejects cross-origin intake and retires the old high route', async () => {
    const { submit } = draft()
    const id = crypto.randomUUID()
    expect(
      (await submit({ ...input, id }, undefined, 'https://other.example'))
        .status
    ).toBe(403)
    expect(
      (
        await submit(
          { ...input, id },
          new URL('https://console.example/api/staff/high/box-build-requests'),
          undefined,
          'step-aud'
        )
      ).status
    ).toBe(404)
    expect(
      await store.d1
        .prepare('SELECT id FROM staff_box_build_requests WHERE id = ?')
        .bind(id)
        .first()
    ).toBeNull()
  })
})
