import { describe, expect, it, vi } from 'vitest'
import type { AccountsDirectory } from '../keycloak'
import type { Delivery } from './contracts'
import { notifications } from './delivery'
import { type Scope } from './scope'
import { sessionActivity, type Observation } from './session-activity'

// Revision 1 shared examples (dd722eae), relative to the Worker clock.
const now = Date.now()
const accountId = 'c00001'
const recipientId = 'user-a'
const org = { version: 1, accountId } as const
const host = { computerId: 'b00001', gatewayId: 'gw-a', generation: 2 }
const writer = {
  ...host,
  scope: 'agent',
  agentId: 'a2',
  upstreamAgentId: 'writer',
} as const
const scope: Scope = {
  access: {
    ...org,
    ...host,
    actorId: recipientId,
    organisationRole: 'member',
    grantRevision: 'g1',
    capabilities: ['discover'],
    expiresAt: now + 60000,
  },
  inventory: {
    ...org,
    computer: host,
    agents: [writer],
    inventoryRevision: 'i1',
    pairedNodeIds: [],
    observedAt: now - 1000,
  },
}
const revoked: Scope = {
  ...scope,
  access: { ...scope.access, capabilities: [], grantRevision: 'g2' },
}
const delivery: Delivery = {
  ...org,
  recipientId,
  channel: 'email',
  enabled: true,
  category: 'incident',
  preferenceRevision: 'p1',
  eventId: 'notice1',
  incidentId: 'incident-1',
  target: writer,
}

describe('People sessions', () => {
  it('scopes rows, totals, UTC bins, presence and cursor continuation independently of audit rights', async () => {
    const session = {
      accountId,
      sessionId: 'first',
      target: writer,
      actor: { kind: 'member', uid: recipientId },
      lastActivity: now - 500,
      retainedUntil: now + 60000,
      status: 'running',
      currentUntil: now + 60000,
      prompt: 'private content',
    } as const
    let active = scope
    const sessions: Observation[] = [
      ...Array.from({ length: 51 }, (_, i) => ({
        ...session,
        sessionId: 's' + String(i).padStart(2, '0'),
      })),
      { ...session, sessionId: 's00' },
      { ...session, sessionId: 'removed', sequence: 2, deleted: true as const },
      { ...session, sessionId: 'removed', sequence: 1 },
      { ...session, accountId: 'c00002' },
      { ...session, target: { ...writer, generation: 1 } },
      { ...session, actor: { kind: 'member' as const, uid: 'hidden' } },
      { ...session, lastActivity: now - 60000 },
      { ...session, retainedUntil: now },
    ]
    const route = sessionActivity({
      enabled: true,
      read: async () => ({
        sessions,
        observedAt: now,
        scopeFor: () => active,
        canSeeMember: (uid) => uid === recipientId,
      }),
    })
    async function read(query = '') {
      const url = new URL(
        'https://console.example/api/accounts/c00001/session-activity?from=' +
          (now - 1000) +
          '&until=' +
          now +
          query
      )
      const response = await route(new Request(url), {
        url,
        dir: { roleOf: async () => 'member' } as unknown as AccountsDirectory,
        identity: { uid: recipientId, email: '', name: '', orgs: [] },
        claws: {} as KVNamespace,
      })
      return response!.json() as Promise<{
        sessions: unknown[]
        nextCursor: string
      }>
    }
    const first = await read()
    expect(first).toMatchObject({
      total: 51,
      present: [recipientId],
      counts: { [new Date(now - 500).toISOString().slice(0, 10)]: 51 },
    })
    expect(first.sessions).toHaveLength(50)
    expect(JSON.stringify(first)).not.toMatch(/private content|writer|hidden/)
    expect(await read('&cursor=' + first.nextCursor)).toMatchObject({
      sessions: [{ sessionId: 's50' }],
      nextCursor: null,
    })
    expect(await read('&agent=a1')).toMatchObject({
      total: 0,
      counts: {},
      present: [],
    })
    expect(await read('&person=hidden')).toMatchObject({
      total: 0,
      counts: {},
      present: [],
    })
    sessions.push({
      ...session,
      sessionId: 'machine',
      sequence: 3,
      actor: { kind: 'automation' as const },
      status: 'completed' as const,
    })
    sessions.push({ ...session, sessionId: 'machine', sequence: 2 })
    expect(await read('&actor=automation')).toMatchObject({
      total: 1,
      present: [],
      sessions: [{ status: 'completed' }],
    })
    expect(await read('&actor=automation&current=1')).toMatchObject({
      total: 0,
    })
    active = revoked
    expect(await read('&cursor=' + first.nextCursor)).toEqual({
      error: 'conflict',
    })
    expect(await read()).toMatchObject({
      total: 0,
      sessions: [],
      counts: {},
      present: [],
    })
  })
})

type Services = Parameters<typeof notifications>[0]
function queue() {
  type Entry = Awaited<ReturnType<Services['store']['update']>>
  const rows = new Map<string, Entry>()
  const send = vi.fn<Services['send']>().mockResolvedValue('sent')
  const services: Services = {
    enabled: true,
    directory: { roleOf: async () => 'member' },
    store: {
      async update(key, change) {
        const next = change(rows.get(key) ?? null)
        rows.set(key, next)
        return next
      },
    },
    preference: async (d) => d,
    audience: async () => ({ scope }),
    destination: async () => ({
      email: 'first@example.test',
      verified: true,
      bounced: false,
    }),
    send,
  }
  return { ...notifications(services), services, send }
}

describe('recipient delivery', () => {
  it('claims one send across duplicate events and competing consumers and re-resolves the destination', async () => {
    const q = queue()
    const [a, b] = await Promise.all([q.enqueue(delivery), q.enqueue(delivery)])
    q.services.destination = async () => ({
      email: 'verified@example.test',
      verified: true,
      bounced: false,
    })
    await Promise.all([q.dispatch(a!), q.dispatch(b!)])
    expect(q.send.mock.calls).toEqual([
      [{ key: a, email: 'verified@example.test', category: 'incident' }],
    ])
    const inbox = await q.enqueue({ ...delivery, channel: 'inbox' })
    expect(await q.dispatch(inbox!)).toBe('sent')
    expect(q.send).toHaveBeenCalledTimes(2)
  })
  it('rechecks grant, membership, revision and bounce after enqueue', async () => {
    for (const change of [
      { audience: async () => ({ scope: revoked }) },
      { directory: { roleOf: async () => null } },
      { preference: async () => ({ ...delivery, preferenceRevision: 'p2' }) },
      {
        destination: async () => ({
          verified: true,
          bounced: true,
          email: 'first@example.test',
        }),
      },
    ]) {
      const q = queue()
      const key = await q.enqueue(delivery)
      Object.assign(q.services, change)
      expect(await q.dispatch(key!)).toBe('suppressed')
      expect(q.send).not.toHaveBeenCalled()
    }
  })
  it('holds an ambiguous send for reconciliation and refuses foreign or unauthorised recipients', async () => {
    const q = queue()
    expect(await q.enqueue({ ...delivery, accountId: 'c00002' })).toBeNull()
    expect(
      await q.enqueue({
        ...delivery,
        category: 'billing',
        target: null,
        incidentId: null,
      })
    ).toBeNull()
    q.send.mockRejectedValueOnce(new Error('unknown outcome'))
    const key = await q.enqueue(delivery)
    expect(await q.dispatch(key!)).toBe('uncertain')
    await q.dispatch((await q.enqueue(delivery))!)
    expect(q.send).toHaveBeenCalledTimes(1)
  })
})
