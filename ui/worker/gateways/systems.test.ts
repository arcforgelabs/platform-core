import { expect, it } from 'vitest'
import { desktopBroker } from './desktop'
import { agentLink, discover, systems } from './systems'

const host = { computerId: 'box', gatewayId: 'gateway', generation: 2 }
const context = { version: 1, accountId: 'org' } as const
const agent = { ...host, agentId: 'second', upstreamAgentId: 'writer' }
const snapshot = {
  ...context,
  computer: host,
  inventoryRevision: 'i',
  pairedNodeIds: ['node'],
  agents: [agent],
}
const actor = { actorId: 'user', sessionId: 'sid' }
const grant = {
  ...context,
  ...host,
  ...actor,
  capabilities: ['discover', 'telemetry', 'agent.open', 'desktop.view'],
  grantRevision: 'g',
  expiresAt: 900000,
}
const read = {
  enabled: true,
  ...context,
  ...actor,
  grants: [grant],
  inventory: [snapshot],
  runtime: [{ ...host, ...context, ids: ['writer'], observedAt: 1 }],
  now: 180000,
}
it('scopes links, paired nodes, backup scope and measurements before search', () => {
  const runtime = { ...host, ...context, ids: ['writer'] }
  expect(
    discover(
      { ...snapshot, agents: [agent, { ...agent, upstreamAgentId: 'other' }] },
      runtime
    )?.agents
  ).toEqual([])
  expect(discover(snapshot, { ...runtime, generation: 1 })).toBeNull()
  expect(
    discover(snapshot, { ...runtime, ids: ['writer', 'writer'] })?.agents
  ).toEqual([])
  expect(
    agentLink(
      read,
      { scope: 'agent', ...agent },
      () => 'https://gateway.example'
    )
  ).toEqual({ href: 'https://gateway.example/new?agent=writer' })
  expect(
    agentLink(
      { ...read, runtime: [] },
      { scope: 'agent', ...agent },
      () => 'https://gateway.example'
    )
  ).toEqual({ code: 'not_found' })
  const sample = {
    ...host,
    ...context,
    nodeId: null,
    cpuPercent: 0,
    storageBytes: 0,
    memoryBytes: null,
    observedAt: read.now,
  }
  const jobs = [
    {
      ...host,
      ...context,
      verified: true,
      lastSuccess: null,
      retentionDays: 7,
    },
  ]
  const rows = systems(read, [sample], jobs, (m) => !m.nodeId)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    agents: [agent],
    metrics: { cpuPercent: 0, memoryBytes: null },
    backup: { retentionDays: 7 },
    desktop: { control: false, audio: false },
  })
  expect(
    systems(read, [{ ...sample, observedAt: 0 }], jobs, () => true)[0].metrics
  ).toBeNull()
  expect(systems(read, [], jobs, () => true, 'node')[0]).toMatchObject({
    agents: [],
    backup: null,
  })
  expect(systems(read, [], jobs, (m) => m.nodeId !== null)).toEqual([])
  expect(systems({ ...read, grants: [] }, [], jobs, () => true, 'box')).toEqual(
    []
  )
})
it('consumes tickets once, separates input and audio and disconnects on revocation', () => {
  let now = 1,
    frames = 0,
    closed = 0,
    view = true
  let resets = 0
  const b = desktopBroker(
    { ...context, ...host, nodeId: 'node', source: 'screen' },
    {
      resetInput: () => {
        resets++
      },
      enabled: () => true,
      now: () => now,
      current: () => ({
        revision: 'r',
        expiresAt: 30000,
        view,
        control: true,
        audio: false,
      }),
    }
  )
  const ticket = b.issue(actor)
  const close = () => {
    closed++
  }
  const id = b.connect(actor, ticket, close)
  const second = b.connect(actor, b.issue(actor), close)
  const send = () => {
    frames++
  }
  expect(() => b.connect(actor, ticket, close)).toThrow()
  expect(() =>
    b.deliver({ ...actor, sessionId: 'else' }, id, 'video', send)
  ).toThrow()
  expect(() => b.deliver(actor, id, 'input', send)).toThrow()
  b.control(actor, id)
  expect(() => b.control(actor, second)).toThrow('conflict')
  b.deliver(actor, id, 'input', send)
  expect(() => b.deliver(actor, id, 'audio', send)).toThrow()
  now += 5000
  expect(() => b.deliver(actor, id, 'input', send)).toThrow()
  view = false
  b.sweep()
  expect(resets).toBe(1)
  expect(closed).toBe(2)
  expect(() => b.deliver(actor, id, 'video', send)).toThrow()
  expect(frames).toBe(1)
})

it('projects only current authorized samples and never exposes paths or invents CPU usage', () => {
  const stats = {
    cpuCount: 8,
    loadAverage: [1, 2, 3],
    memoryTotalBytes: 100,
    memoryFreeBytes: 40,
    diskTotalBytes: 300,
    diskAvailableBytes: 120,
    diskPath: '/private',
    disks: [{ path: '/private' }],
  }
  const sample = {
    ...host,
    ...context,
    nodeId: null,
    observedAt: read.now,
    stats,
  }
  const samples = [
    { ...sample, observedAt: read.now - 30001 },
    { ...sample, generation: 1, observedAt: read.now - 1 },
    { ...sample, accountId: 'other', observedAt: read.now - 2 },
    sample,
    sample,
    { ...sample, nodeId: 'node', observedAt: read.now - 120000 },
  ]
  const rows = systems(read, samples, [], () => true)
  const expected = {
    observedAt: read.now,
    cpuPercent: null,
    cpuCount: 8,
    loadAverage: [1, 2, 3],
    memoryBytes: 60,
    memoryTotalBytes: 100,
    storageBytes: 180,
    storageTotalBytes: 300,
  }
  expect(rows[0].history).toEqual([expected])
  expect(rows[0].metrics).toEqual(expected)
  expect(rows[1].metrics?.observedAt).toBe(read.now - 120000)
  expect(
    systems(read, samples, [], (_, action) => action === 'discover')[0]
  ).toMatchObject({ metrics: null, history: null })
  expect(
    systems(
      read,
      [sample, { ...sample, stats: { ...stats, memoryFreeBytes: 2 } }],
      [],
      () => true
    )[0].history
  ).toBeNull()
  const many = Array.from({ length: 121 }, (_, i) => ({
    ...sample,
    observedAt: read.now - i,
  }))
  const history = systems(read, many, [], () => true)[0].history
  expect(history).toHaveLength(120)
  expect(history?.[0].observedAt).toBe(read.now - 119)
})
