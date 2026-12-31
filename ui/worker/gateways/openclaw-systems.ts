import { permits, type Access } from '../pg/access'
import type { ConnectorChannel } from './connector-transport'
import type { desktopBroker } from './desktop'
import type { GatewaySources } from './evidence'

type Broker = ReturnType<typeof desktopBroker>
type Owner = Parameters<Broker['connect']>[0]
type Source = { kind: 'host' } | { kind: 'node'; nodeId: string }

// Only a trusted, already authenticated stock client on the pinned channel.
// The bridge consumes RFB privately and emits decoded frames, never raw RFB,
// credentials, clipboard data, URLs or audio. Abort must close the socket.
export type StockChannel = {
  request(
    method: 'system.info',
    params: Record<string, never>,
    signal: AbortSignal
  ): Promise<unknown>
  request(
    method: 'node.describe',
    params: { nodeId: string },
    signal: AbortSignal
  ): Promise<unknown>
  request(
    method: 'desktop.observe',
    params: { source: Source; control: false },
    signal: AbortSignal
  ): Promise<unknown>
  request(
    method: 'desktop.release',
    params: { wsPath: string },
    signal: AbortSignal
  ): Promise<unknown>
  view?(
    wsPath: string,
    signal: AbortSignal,
    frame: (video: Uint8Array) => void,
    ended: () => void
  ): Promise<void>
}

// Issued independently of the channel, scoped to the exact actor, membership,
// pairing, generation and privacy approval. Abort on any change, including
// enrollment loss, sign-out, channel replacement and the feature kill switch.
export type SystemPolicy = {
  discoverNode?(grant: Access, nodeId: string): AbortSignal | null
  telemetry?(grant: Access, nodeId: string | null): AbortSignal | null
  desktop?(
    grant: Access,
    owner: Owner,
    target: Broker['target']
  ): AbortSignal | null
}
type Open = (
  grant: Access,
  signal: AbortSignal,
  action: string
) => Promise<{
  channel: ConnectorChannel
  current(): boolean
  retained(): Promise<boolean>
} | null>
type Systems = NonNullable<GatewaySources['systems']>
type Sample = Awaited<ReturnType<Systems>>['samples'][number]

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Convert the two stock payloads at the private boundary, dropping even
// admin-only paths before returning to the Console evidence adapter.
function sample(
  grant: Access,
  nodeId: string | null,
  result: unknown,
  started: number
): Sample | null {
  if (!record(result)) return null
  const stats = nodeId === null ? result : result.hostStats
  if (
    nodeId !== null &&
    (result.nodeId !== nodeId ||
      result.paired !== true ||
      result.connected !== true)
  )
    return null
  if (!record(stats)) return null
  const observedAt = nodeId === null ? started : stats.updatedAtMs
  if (
    typeof observedAt !== 'number' ||
    !Number.isSafeInteger(observedAt) ||
    observedAt < 0 ||
    observedAt > Date.now() ||
    Date.now() - observedAt > (nodeId === null ? 30000 : 120000)
  )
    return null
  const numeric = (n: unknown) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined
  const memoryTotalBytes = numeric(stats.memoryTotalBytes)
  const memoryFreeBytes = numeric(stats.memoryFreeBytes)
  if (
    !memoryTotalBytes ||
    memoryFreeBytes === undefined ||
    memoryFreeBytes > memoryTotalBytes
  )
    return null
  const load = stats.loadAverage
  const { accountId, computerId, gatewayId, generation } = grant
  return {
    accountId,
    computerId,
    gatewayId,
    generation,
    nodeId,
    observedAt,
    stats: {
      cpuCount: numeric(stats.cpuCount),
      loadAverage:
        Array.isArray(load) &&
        load.length === 3 &&
        load.every((n) => Number.isFinite(n) && n >= 0)
          ? [...load]
          : undefined,
      memoryTotalBytes,
      memoryFreeBytes,
      diskTotalBytes: numeric(stats.diskTotalBytes),
      diskAvailableBytes: numeric(stats.diskAvailableBytes),
    },
  }
}

export function openClawSystems(open: Open, policy?: SystemPolicy) {
  function systemRead(signal: AbortSignal): Systems {
    return async (grant, nodes) => {
      const samples: Sample[] = []
      const decisions = new Map<string | null, () => boolean>()
      const host = { ...grant }
      const visible = new Map<string, AbortSignal>()
      const discover = (id: string | null) =>
        !signal.aborted &&
        permits(grant, host, 'discover') &&
        (id === null || visible.get(id)?.aborted === false)
      if (policy?.discoverNode && discover(null)) {
        for (const nodeId of nodes) {
          if (
            !nodeId.trim() ||
            nodeId.trim() !== nodeId ||
            nodes.indexOf(nodeId) !== nodes.lastIndexOf(nodeId)
          )
            continue
          const permission = policy.discoverNode(grant, nodeId)
          if (permission && !permission.aborted) visible.set(nodeId, permission)
        }
      }
      const details = {
        samples,
        backups: [],
        permits(target: { nodeId: string | null }, action: string) {
          if (!discover(target.nodeId)) return false
          if (action === 'discover') return true
          return (
            action === 'telemetry' && decisions.get(target.nodeId)?.() === true
          )
        },
      }
      if (
        !policy?.telemetry ||
        !permits(grant, host, 'telemetry') ||
        signal.aborted
      )
        return details
      const route = await open(grant, signal, 'telemetry').catch(() => null)
      const rpc = route?.channel.stock
      if (!route || !rpc || !route.current()) return details
      const timeout = AbortSignal.timeout(5000)
      for (const nodeId of [null, ...visible.keys()]) {
        if (timeout.aborted || !route.current() || route.channel.stock !== rpc)
          break
        if (!discover(nodeId)) continue
        const lease = policy.telemetry(grant, nodeId)
        if (!lease || lease.aborted || !route.current()) continue
        const current = () =>
          discover(nodeId) &&
          !lease.aborted &&
          route.current() &&
          route.channel.stock === rpc
        const request = AbortSignal.any([
          signal,
          lease,
          timeout,
          ...(nodeId === null ? [] : [visible.get(nodeId)!]),
        ])
        try {
          const started = Date.now()
          const reply =
            nodeId === null
              ? await rpc.request('system.info', {}, request)
              : await rpc.request('node.describe', { nodeId }, request)
          if (!current() || request.aborted) continue
          const row = sample(grant, nodeId, reply, started)
          if (row) samples.push(row)
          decisions.set(nodeId, current)
        } catch {
          // A missing measurement never authorizes a fallback read.
        }
      }
      if (
        !route.current() ||
        !(await route.retained().catch(() => false)) ||
        !route.current()
      ) {
        samples.length = 0
        decisions.clear()
      }
      details.samples = samples.filter(
        (row) => decisions.get(row.nodeId)?.() === true
      )
      return details
    }
  }
  // Trusted stream bridge only. A broker ticket is consumed before observe.
  // The browser receives neither the upstream token nor a channel handle.
  async function observeDesktop(
    grant: Access,
    owner: Owner,
    broker: Broker,
    ticket: string,
    signal: AbortSignal,
    send: (video: Uint8Array) => void
  ) {
    const target = broker.target
    const subject = Object.freeze({ ...owner })
    const nodeId = target.nodeId
    const source: Source =
      nodeId === null ? { kind: 'host' } : { kind: 'node', nodeId }
    if (
      !policy?.desktop ||
      signal.aborted ||
      !subject.sessionId ||
      !subject.actorId ||
      target.source !== source.kind ||
      (nodeId !== null && (!nodeId.trim() || nodeId.trim() !== nodeId)) ||
      !permits(grant, { ...target, actorId: subject.actorId }, 'desktop.view')
    )
      return null
    const lease = policy.desktop(grant, subject, target)
    if (!lease || lease.aborted) return null
    const stop = new AbortController()
    const lifetime = AbortSignal.any([signal, lease, stop.signal])
    let id: string | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let release: (() => void) | undefined
    function close() {
      if (stop.signal.aborted) return
      stop.abort()
      clearTimeout(timer)
      try {
        release?.()
      } catch {
        /* Local teardown must still complete. */
      }
      if (id) {
        try {
          broker.close(subject, id)
        } catch {
          /* Already revoked or closed. */
        }
      }
    }
    lifetime.addEventListener('abort', close, { once: true })
    try {
      id = broker.connect(subject, ticket, close, grant.grantRevision)
      const deadline = Math.min(grant.expiresAt, Date.now() + 15000)
      timer = setTimeout(close, Math.max(0, deadline - Date.now()))
      const route = await open(grant, lifetime, 'desktop.view')
      const rpc = route?.channel.stock
      if (!route || !rpc?.view || !route.current() || lifetime.aborted)
        throw Error()
      const session = id
      function checked(deliver: () => void) {
        if (
          lifetime.aborted ||
          Date.now() >= deadline ||
          !route?.current() ||
          route.channel.stock !== rpc
        )
          throw Error()
        broker.deliver(subject, session, 'video', deliver)
      }
      checked(() => {})
      const result = await rpc.request(
        'desktop.observe',
        { source, control: false },
        lifetime
      )
      if (
        !record(result) ||
        typeof result.wsPath !== 'string' ||
        !/^\/desktop\/observe\?token=[a-f0-9]{48}$/.test(result.wsPath)
      )
        throw Error()
      const wsPath = result.wsPath
      release = () => {
        void rpc
          .request('desktop.release', { wsPath }, AbortSignal.timeout(3000))
          .catch(() => {})
      }
      if (lifetime.aborted) {
        release()
        return null
      }
      const expires = result.expiresAtMs
      if (
        result.transport !== 'rfb' ||
        result.control !== false ||
        typeof expires !== 'number' ||
        !Number.isSafeInteger(expires) ||
        expires <= Date.now() ||
        expires > Date.now() + 60000 ||
        !(await route.retained()) ||
        expires <= Date.now()
      )
        throw Error()
      checked(() => {})
      clearTimeout(timer)
      timer = setTimeout(
        close,
        Math.max(0, Math.min(deadline, expires) - Date.now())
      )
      await rpc.view(
        wsPath,
        lifetime,
        (frame) => {
          try {
            if (Date.now() >= expires) throw Error()
            checked(() => send(frame))
          } catch {
            close()
          }
        },
        close
      )
      if (Date.now() >= expires) throw Error()
      checked(() => {})
      return { close }
    } catch {
      close()
      return null
    }
  }
  return { systemRead, observeDesktop }
}
