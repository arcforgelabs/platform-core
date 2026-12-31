import { expect, it, vi } from 'vitest'
import type { Access } from '../pg/access'
import {
  connectorTransport,
  type ConnectorChannel,
} from './connector-transport'
import { desktopBroker } from './desktop'
import type { StockChannel } from './openclaw-systems'

const host = {
  accountId: 'org',
  computerId: 'box',
  gatewayId: 'gateway',
  generation: 2,
}
const owner = { actorId: 'user', sessionId: 'session' }
const wsPath = '/desktop/observe?token=' + 'a'.repeat(48)
function fixture() {
  const expiresAt = Date.now() + 60000
  const grant: Access = {
    ...host,
    actorId: owner.actorId,
    version: 1,
    grantRevision: 'rev',
    organisationRole: 'member',
    expiresAt,
    capabilities: ['discover', 'telemetry', 'desktop.view'],
  }
  const pin = {
    ...host,
    expiresAt,
    publicKey: 'a'.repeat(43),
    revision: 'enrolled',
  }
  const lease = new AbortController()
  const signal = new AbortController().signal
  const stats = {
    memoryTotalBytes: 100,
    memoryFreeBytes: 40,
    loadAverage: [1, 2, 3],
    diskPath: '/private',
    hostname: 'sensitive',
  }
  const request = vi.fn(async (method: string): Promise<unknown> => {
    if (method === 'system.info') return stats
    if (method === 'node.describe')
      return {
        nodeId: 'node',
        paired: true,
        connected: true,
        hostStats: { ...stats, updatedAtMs: Date.now() },
      }
    if (method === 'desktop.observe')
      return {
        wsPath,
        transport: 'rfb',
        control: false,
        expiresAtMs: Date.now() + 30000,
      }
    return { released: true }
  })
  const view = vi.fn<NonNullable<StockChannel['view']>>(async () => {})
  const channel: ConnectorChannel = {
    ...grant,
    enrolledKey: pin.publicKey,
    current: () => true,
    request: vi.fn(),
    stock: { request, view },
  }
  const service = {
    enabled: () => true,
    keys: async () => [pin],
    channel: async () => channel,
  }
  const transport = connectorTransport({
    ...service,
    systemPolicy: {
      discoverNode: (_, id) => (id === 'denied' ? null : lease.signal),
      telemetry: (_, id) => (id === 'denied' ? null : lease.signal),
      desktop: () => lease.signal,
    },
  })
  const broker = desktopBroker(
    { ...host, source: 'node', nodeId: 'node' },
    {
      enabled: () => true,
      now: Date.now,
      resetInput: () => {},
      current: () => ({
        revision: 'rev',
        expiresAt,
        view: true,
        control: false,
        audio: false,
      }),
    }
  )
  const send = vi.fn()
  const attach = (ticket: string) =>
    transport.observeDesktop(grant, owner, broker, ticket, signal, send)
  return {
    request,
    grant,
    lease,
    channel,
    transport,
    service,
    pin,
    signal,
    view,
    broker,
    send,
    attach,
  }
}
it('uses only authorized pinned stock reads, strips private fields and rechecks revocation', async () => {
  const { service, grant, transport, request, signal, lease, channel } =
    fixture()
  await connectorTransport(service).systemRead(signal)(grant, ['node'])
  await transport.systemRead(signal)({ ...grant, capabilities: ['discover'] }, [
    'node',
  ])
  expect(request).not.toHaveBeenCalled()
  const result = await transport.systemRead(signal)(grant, ['node', 'denied'])
  expect(request.mock.calls.map((c) => c[0])).toEqual([
    'system.info',
    'node.describe',
  ])
  expect(request).toHaveBeenLastCalledWith(
    'node.describe',
    { nodeId: 'node' },
    expect.any(AbortSignal)
  )
  expect(result.samples.map((r) => r.nodeId)).toEqual([null, 'node'])
  expect(JSON.stringify(result.samples)).not.toMatch(
    /private|hostname|sensitive/
  )
  const node = { ...host, nodeId: 'node' }
  expect(result.permits(node, 'telemetry')).toBe(true)
  expect(result.permits(node, 'desktop.view')).toBe(false)
  lease.abort()
  expect(result.permits(node, 'telemetry')).toBe(false)
  channel.enrolledKey = 'untrusted'
  expect((await transport.systemRead(signal)(grant, [])).samples).toEqual([])
})
it('keeps an authorized pairing visible during an outage or without telemetry rights', async () => {
  const { transport, request, grant, signal, lease } = fixture()
  const node = { ...host, nodeId: 'node' }
  const read = transport.systemRead(signal)
  const basic = await read({ ...grant, capabilities: ['discover'] }, [
    'node',
    'denied',
  ])
  expect(basic.permits(node, 'discover')).toBe(true)
  expect(basic.permits({ ...node, nodeId: 'denied' }, 'discover')).toBe(false)
  expect(request).not.toHaveBeenCalled()
  request.mockRejectedValue(Error('offline'))
  const result = await read(grant, ['node'])
  expect(result.permits(node, 'discover')).toBe(true)
  expect(result.permits(node, 'telemetry')).toBe(false)
  expect(result.samples).toEqual([])
  lease.abort()
  expect(result.permits(node, 'discover')).toBe(false)
})
it('drops stale and mismatched node observations and in-flight enrollment changes', async () => {
  const { transport, grant, pin, request, signal, channel } = fixture()
  const read = transport.systemRead(signal)
  const node = {
    paired: true,
    connected: true,
    nodeId: 'node',
    hostStats: {
      memoryTotalBytes: 100,
      memoryFreeBytes: 40,
      updatedAtMs: Date.now() - 121000,
    },
  }
  for (const report of [
    node,
    {
      ...node,
      nodeId: 'other',
      hostStats: { ...node.hostStats, updatedAtMs: Date.now() },
    },
  ]) {
    request.mockResolvedValueOnce(null).mockResolvedValueOnce(report)
    expect((await read(grant, ['node'])).samples).toEqual([])
  }
  request.mockImplementationOnce(async () => {
    pin.revision = 'replaced'
    return { memoryTotalBytes: 100, memoryFreeBytes: 40 }
  })
  expect((await read(grant, [])).samples).toEqual([])
  channel.enrolledKey = 'untrusted'
  request.mockClear()
  await read(grant, [])
  expect(request).not.toHaveBeenCalled()
})
it('consumes a bound view ticket once, releases on revocation and never returns a stream path', async () => {
  const { grant, broker, attach, lease, send, view, request } = fixture()
  const ticket = broker.issue(owner)
  grant.grantRevision = 'other'
  expect(await attach(ticket)).toBeNull()
  expect(request).not.toHaveBeenCalled()
  grant.grantRevision = 'rev'
  const viewer = await attach(ticket)
  expect(Object.keys(viewer!)).toEqual(['close'])
  expect(request).toHaveBeenCalledExactlyOnceWith(
    'desktop.observe',
    { source: { kind: 'node', nodeId: 'node' }, control: false },
    expect.any(AbortSignal)
  )
  expect(await attach(ticket)).toBeNull()
  const [path, signal, frame] = view.mock.calls[0]
  expect(path).toBe(wsPath)
  frame(new Uint8Array([1]))
  lease.abort()
  frame(new Uint8Array([2]))
  expect(signal.aborted).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenLastCalledWith(
    'desktop.release',
    { wsPath },
    expect.any(AbortSignal)
  )
})
it('rejects an upgraded control grant or external stream path before attachment', async () => {
  const { request, broker, attach, view } = fixture()
  for (const override of [
    { control: true },
    { wsPath: 'https://other.example/' },
    { expiresAtMs: Date.now() - 1 },
  ]) {
    request.mockResolvedValueOnce({
      transport: 'rfb',
      wsPath,
      control: false,
      expiresAtMs: Date.now() + 10000,
      ...override,
    })
    expect(await attach(broker.issue(owner))).toBeNull()
  }
  expect(view).not.toHaveBeenCalled()
  expect(
    request.mock.calls.map((c) => c[0]).filter((m) => m === 'desktop.release')
  ).toHaveLength(2)
})
