import { it, expect } from 'vitest'
import { editHealth } from '../connector/health-decision'
import { pgDatabase } from '../db'
import { testPools } from '../pg/test-pool'
import type { RouteContext } from '../routes/context'
import { checkWrite, type WriteFence } from './admission'
import { correlate } from './alloy'
import { inboxAudience } from './audience'
import { handleInbox } from './inbox-api'
import { notificationsRoute } from './route'
import { availability, investigate, shadowScheduler } from './service'
import { compareShadow } from './shadow'
import {
  recordSignal,
  inbox,
  incidentEvents,
  receipt,
  expireSignals,
} from './store'

const now = Date.now()
const target = {
  scope: 'gateway',
  computerId: 'b00001',
  gatewayId: 'g',
  generation: 2,
} as const
const accountId = 'c00001'
const grant = {
  ...target,
  accountId,
  recipient: 'first',
  grantRevision: 'g1',
  agents: [{ agentId: 'agent1', upstreamAgentId: 'main' }],
  expiresAt: now + 60000,
}
const inventory = {
  accountId,
  target,
  validFrom: now - 180000,
  verifiedUntil: now + 60000,
  configurationAt: now - 1000,
  reports: [now - 10000, now - 1000],
}
const series = (name: string, value: string) => ({
  metric: { __name__: name, box: 'b00001', host: 'prod-gw-b00001-01' },
  values: [
    [(now - 61000) / 1000, value],
    [(now - 1000) / 1000, value],
  ] as [number, string][],
})
const down = correlate(
  inventory,
  [series('up', '1'), series('probe_success', '0')],
  now
)!

it('requires fresh paired probes, signed reports and configuration for recovery', () => {
  expect(down.state).toBe('offline')
  expect(correlate(inventory, [], now)).toBeNull()
  const good = [series('up', '1'), series('probe_success', '1')]
  expect(correlate({ ...inventory, reports: [now] }, good, now)?.state).toBe(
    'unknown'
  )
  expect(correlate(inventory, good, now)?.state).toBe('connected')
})

it('keeps one gateway incident and scopes its receipts to the recipient and occurrence', async () => {
  const pools = await testPools()
  try {
    const db = pgDatabase(pools.system, { role: 'system' })
    const app = pgDatabase(pools.app, {
      role: 'app',
      account: accountId,
      boxes: [target.computerId],
    })
    const tick = shadowScheduler()
    const env = {
      BOX_STATUS_READ: JSON.stringify({
        url: 'https://monitor.example/api/prom',
        user: 'fixture',
        token: 'fixture',
      }),
    }
    const fetcher = async () =>
      Response.json({
        status: 'success',
        data: { result: [series('up', '1'), series('probe_success', '0')] },
      })
    expect(await tick(env, db, [inventory], now, fetcher)).toEqual({
      status: 'shadow',
      accepted: 1,
    })
    expect(await tick(env, db, [inventory], now, fetcher)).toEqual({
      status: 'skipped',
    })
    expect(await recordSignal(db, down, now)).toBe(false)
    await recordSignal(
      db,
      {
        ...down,
        source: 'runtime',
        target: {
          ...target,
          scope: 'agent',
          agentId: 'agent1',
          upstreamAgentId: 'main',
        },
      },
      now
    )
    expect(await inbox(db, grant, now)).toHaveLength(1)
    const [first] = await inbox(db, grant, now)
    expect(first.title).toContain('offline')
    const input = {
      inventoryRevision: 'i1',
      maintenanceRevision: 'm1',
      maintenanceClear: true,
      verifiedUntil: now + 60000,
      version: 1 as const,
      accountId,
      target,
      enabled: true,
      now,
      evidence: [],
      access: { version: 1 as const, ...grant, capabilities: ['discover'] },
    }
    expect(await availability(db, input)).toMatchObject({
      state: 'offline',
      incidentId: first.occurrence,
      allowedActions: [],
    })
    expect(
      await investigate(
        db,
        accountId,
        target,
        first.occurrence,
        async () => false
      )
    ).toBeNull()
    expect(
      (
        await investigate(
          db,
          accountId,
          target,
          first.occurrence,
          async () => true
        )
      )?.dashboardPath
    ).toContain('/d/managed-box-health?var-box=b00001')
    expect(
      await receipt(
        db,
        { ...grant, accountId: 'c00002' },
        first.occurrence,
        'dismiss',
        now
      )
    ).toBe(false)
    expect(
      await receipt(
        db,
        { ...grant, generation: 3 },
        first.occurrence,
        'dismiss',
        now
      )
    ).toBe(false)
    await expect(inbox(app, grant, now)).rejects.toThrow(/permission denied/)
    const ctx = {
      db,
      enabled: true,
      authorize: async () => ({
        accountId,
        recipient: grant.recipient,
        grants: [grant],
      }),
    }
    const base = 'https://console.example/api/accounts/c00001/notifications'
    const identity = {
      uid: grant.recipient,
      email: 'user@example.test',
      name: 'User',
      orgs: [accountId],
    }
    let member = true
    const dir = {
      membershipsOf: async () => (member ? [{ id: accountId }] : []),
      members: async () => [{ ...identity, role: 'owner' }],
      boxUsers: async () => [{ uid: identity.uid, level: 'administer' }],
      memberGroupPaths: async () => new Set(),
    }
    const route = notificationsRoute({
      enabled: true,
      db,
      load: async (accountId, actorId) => ({
        accountId,
        actorId,
        grantRevision: 'g1',
        expiresAt: grant.expiresAt,
        assignment: { mode: 'all', defaultLevel: 'admin' },
        computers: [
          {
            ...target,
            accountId,
            verifiedLevels: ['admin'],
            runtime: ['discover'],
            policy: ['discover'],
          },
        ],
      }),
      inventory: async () => [
        {
          version: 1,
          accountId,
          computer: target,
          inventoryRevision: 'i1',
          agents: [],
        },
      ],
    })
    const get = async () =>
      route(new Request(base), {
        identity,
        dir,
        url: new URL(base),
      } as unknown as RouteContext)
    expect(await (await get())?.json()).toMatchObject({
      count: 1,
      items: [{ gatewayId: 'g', generation: 2, occurrence: first.occurrence }],
    })
    member = false
    expect((await get())?.status).toBe(404)
    let requests = 0
    const revoked = await handleInbox(new Request(base), {
      ...ctx,
      authorize: async () => {
        const user = await ctx.authorize()
        if (requests++ > 0) user.grants = []
        return user
      },
    })
    expect(revoked.status).toBe(404)
    const mark = () =>
      handleInbox(
        new Request(base + '/' + first.occurrence + '/receipt', {
          method: 'PUT',
          body: JSON.stringify({ action: 'dismiss' }),
        }),
        ctx
      )
    expect((await mark()).status).toBe(200)
    expect((await mark()).status).toBe(200)
    expect(await (await handleInbox(new Request(base), ctx)).json()).toEqual({
      count: 0,
      items: [],
    })
    expect(await incidentEvents(db, grant, now)).toMatchObject([
      { eventId: first.occurrence, target: { scope: 'gateway' } },
    ])
    expect(await inbox(db, { ...grant, recipient: 'other' }, now)).toEqual([
      first,
    ])
    await recordSignal(
      db,
      {
        ...down,
        observedAt: now - 500,
        sequence: now - 500,
        state: 'connected',
      },
      now
    )
    await recordSignal(db, { ...down, observedAt: now, sequence: now }, now)
    const [next] = await inbox(db, grant, now)
    expect(next.occurrence).not.toBe(first.occurrence)
    await expireSignals(db, now + 60000)
    expect(
      (await inbox(db, { ...grant, expiresAt: now + 90000 }, now + 60000))[0]
        .title
    ).toContain('fresh check')
  } finally {
    await pools.pg.close()
  }
}, 60000)

it('rechecks the authoritative snapshot on claim and apply', async () => {
  const change = {
    version: 1 as const,
    accountId,
    target,
    operationId: 'op',
    actorId: 'u',
    grantRevision: 'g1',
    healthRevision: 'h1',
    expectedRevision: 'r1',
    expiresAt: now + 10000,
  }
  const access = {
    ...change,
    ...target,
    capabilities: ['discover', 'gateway.edit'],
  }
  const report = {
    ...down,
    source: 'connector' as const,
    state: 'connected' as const,
    allowedActions: ['gateway.edit'],
    healthRevision: 'h1',
  }
  const snapshot = {
    ...change,
    enabled: true,
    now,
    access,
    revision: 'r1',
    evidence: [report, { ...down, state: 'connected' as const }],
    verifiedUntil: now + 20000,
    maintenanceClear: true,
    inventoryRevision: 'i1',
    maintenanceRevision: 'm1',
  }
  const fence: WriteFence = {
    transaction: async (_stage, _change, check) => check(snapshot),
  }
  change.healthRevision = (await editHealth(snapshot)).healthRevision!
  expect((await checkWrite(fence, 'enqueue', change)).ok).toBe(true)
  snapshot.evidence.reverse()
  expect((await checkWrite(fence, 'claim', change)).ok).toBe(true)
  snapshot.maintenanceRevision = 'm2'
  expect(await checkWrite(fence, 'apply', change)).toEqual({
    ok: false,
    code: 'conflict',
  })
  change.healthRevision = (await editHealth(snapshot)).healthRevision!
  access.grantRevision = 'g2'
  expect(await checkWrite(fence, 'claim', change)).toEqual({
    ok: false,
    code: 'conflict',
  })
  access.grantRevision = 'g1'
  snapshot.now = change.expiresAt
  expect(await checkWrite(fence, 'apply', change)).toEqual({
    ok: false,
    code: 'expired',
  })
})

it('joins Inbox access to unique inventory in the granted generation', async () => {
  const identity = {
    uid: 'first',
    email: 'person@example.test',
    name: 'Person',
    orgs: [accountId],
  }
  const access = {
    version: 1 as const,
    accountId,
    actorId: identity.uid,
    grantRevision: 'g1',
    organisationRole: 'member' as const,
    ...target,
    expiresAt: now + 60000,
    capabilities: ['discover' as const],
  }
  const agent = { ...target, agentId: 'agent', upstreamAgentId: 'main' }
  const row = {
    version: 1 as const,
    accountId,
    computer: { ...target, generation: Number(target.generation) },
    inventoryRevision: 'i1',
    agents: [agent],
  }
  const read = inboxAudience(
    { visible: async () => [access] },
    identity,
    accountId,
    async () => [row]
  )
  expect((await read()).grants[0].agents).toMatchObject([{ agentId: 'agent' }])
  row.computer = { ...target, generation: 1 }
  expect((await read()).grants).toEqual([])
})

it('compares shadow recovery without treating gaps as success', () => {
  const row = { host: inventory, reference: 'offline' as const }
  expect(compareShadow([row], [], now).unknown).toBe(1)
  expect(compareShadow([row, row], [], now).ambiguous).toBe(2)
  expect(
    compareShadow([row], [series('up', '1'), series('probe_success', '1')], now)
      .falseRecovery
  ).toBe(1)
})
