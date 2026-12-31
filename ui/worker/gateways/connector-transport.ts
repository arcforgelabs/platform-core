import type { confirmRename } from '../customize/publication'
import { verifyInventory, type SignedSource } from '../customize/signed'
import { permits, type Access } from '../pg/access'
import type { gatewayTransaction } from '../pg/operations'
import type { connectorBindings } from './connector-bindings'
import {
  openClawSystems,
  type SystemPolicy,
  type StockChannel,
} from './openclaw-systems'

type Host = Pick<
  Access,
  'accountId' | 'computerId' | 'gatewayId' | 'generation'
>
type Pin = Host & { publicKey: string; expiresAt: number }
type RecordState = Host & { revision: string; pin: Pin | null }
type Read = Parameters<SignedSource['read']>[0]
type Reply = NonNullable<Awaited<ReturnType<SignedSource['read']>>>
type Receipt = Parameters<typeof confirmRename>[2]
type Operation = Parameters<typeof confirmRename>[1]
type Services = Parameters<typeof connectorBindings>[3]
type Scope = Host & Pick<Access, 'actorId' | 'grantRevision'>
export type ConnectorChannel = Scope & {
  // Supplied only by the authenticated reverse-channel owner.
  stock?: StockChannel
  enrolledKey: string
  current(): boolean
  request(
    method: 'arcforge.inventory.read',
    query: Read,
    signal: AbortSignal
  ): Promise<Reply | null>
  request(
    method: 'arcforge.inventory.rename' | 'arcforge.inventory.picture',
    query: { operationId: string; enrollmentRevision: string },
    signal: AbortSignal
  ): Promise<Receipt | null>
}
function matches(a: Host, b: Host) {
  return (
    a.accountId === b.accountId &&
    a.computerId === b.computerId &&
    a.gatewayId === b.gatewayId &&
    a.generation === b.generation
  )
}
function live(scope: Scope, channel: ConnectorChannel, signal: AbortSignal) {
  return (
    !signal.aborted &&
    channel.current() === true &&
    matches(scope, channel) &&
    !!scope.actorId &&
    scope.actorId === channel.actorId &&
    !!scope.grantRevision &&
    scope.grantRevision === channel.grantRevision
  )
}
function valid(host: Host) {
  return (
    [host.accountId, host.computerId, host.gatewayId].every(
      (v) => typeof v === 'string' && !!v.trim()
    ) &&
    Number.isSafeInteger(host.generation) &&
    host.generation > 0
  )
}
function key(h: Host) {
  return JSON.stringify(['inventory.enrollment.v1', h.accountId, h.computerId])
}

// Private provisioning service only. The caller obtains the pin and approval
// independently of the channel. Never expose replace or revoke to pilot routes.
export function enrollmentStore(
  accountId: string,
  run: ReturnType<typeof gatewayTransaction>
) {
  async function replace(
    host: Host,
    prior: string | null,
    pin: Pin | null,
    assertCurrent: () => void
  ) {
    if (!accountId || host.accountId !== accountId || !valid(host))
      throw Error('denied')
    return run(async (tx) => {
      const record = await tx.get<RecordState>(key(host))
      if (
        (record?.revision ?? null) !== prior ||
        (record &&
          (host.generation < record.generation ||
            (host.generation === record.generation && !matches(record, host))))
      )
        throw Error('conflict')
      assertCurrent()
      if (
        pin &&
        (!Number.isSafeInteger(pin.expiresAt) || pin.expiresAt <= Date.now())
      )
        throw Error('expired')
      const revision = crypto.randomUUID()
      await tx.put(key(host), {
        accountId,
        computerId: host.computerId,
        gatewayId: host.gatewayId,
        generation: host.generation,
        revision,
        pin,
      })
      assertCurrent()
      return revision
    })
  }
  return {
    async enroll(
      input: Pin,
      prior: string | null,
      channel: ConnectorChannel,
      signal: AbortSignal,
      assertCurrent: () => void
    ) {
      const { computerId, gatewayId, generation, publicKey, expiresAt } = input
      const pin = {
        accountId: input.accountId,
        computerId,
        gatewayId,
        generation,
        publicKey,
        expiresAt,
      }
      const scope = {
        ...pin,
        actorId: channel.actorId,
        grantRevision: channel.grantRevision,
      }
      function guard() {
        assertCurrent()
        if (
          accountId !== pin.accountId ||
          !valid(pin) ||
          !live(scope, channel, signal) ||
          channel.enrolledKey !== publicKey ||
          !Number.isSafeInteger(expiresAt) ||
          expiresAt <= Date.now()
        )
          throw Error('denied')
      }
      guard()
      const report = await verifyInventory(
        {
          key: async () => {
            guard()
            return publicKey
          },
          now: Date.now,
          read: (q) => channel.request('arcforge.inventory.read', q, signal),
        },
        {
          version: 1,
          accountId,
          kind: 'agents.list',
          target: { computerId, gatewayId, generation, scope: 'gateway' },
        }
      )
      if (
        !report ||
        !report.reply ||
        typeof report.reply !== 'object' ||
        !('agents' in report.reply) ||
        !Array.isArray(report.reply.agents)
      )
        throw Error('unverified')
      return replace(pin, prior, pin, guard)
    },
    revoke(host: Host, prior: string, assertCurrent: () => void) {
      return replace({ ...host }, prior, null, assertCurrent)
    },
    async keys(grant: Access) {
      if (
        grant.accountId !== accountId ||
        !valid(grant) ||
        !permits(grant, grant, 'discover')
      )
        return []
      const state = await run((tx) => tx.get<RecordState>(key(grant)))
      if (
        !state?.pin ||
        !matches(state, grant) ||
        !matches(state.pin, grant) ||
        !Number.isSafeInteger(state.pin.expiresAt) ||
        state.pin.expiresAt <= Date.now()
      )
        return []
      return [{ ...state.pin, revision: state.revision }]
    },
  }
}

type Connection = {
  keys: ReturnType<typeof enrollmentStore>['keys']
  channel(grant: Access, signal: AbortSignal): Promise<ConnectorChannel | null>
  enabled(): boolean
  writesEnabled?(): boolean
  systemPolicy?: SystemPolicy
}
export function connectorTransport(service: Connection) {
  async function open(grant: Access, signal: AbortSignal, action: string) {
    const scope = { ...grant }
    const admitted = () =>
      service.enabled() === true &&
      !signal.aborted &&
      permits(grant, scope, action) &&
      grant.grantRevision === scope.grantRevision &&
      (action !== 'agent.edit' || service.writesEnabled?.() === true)
    if (!admitted()) return null
    const channel = await service.channel(grant, signal)
    if (!channel || !admitted() || !live(scope, channel, signal)) return null
    const keys = await service.keys(grant)
    if (
      keys.length !== 1 ||
      !matches(keys[0], scope) ||
      !keys[0].revision ||
      !Number.isSafeInteger(keys[0].expiresAt) ||
      !/^[A-Za-z0-9_-]{43}$/.test(keys[0].publicKey)
    )
      return null
    const { publicKey, expiresAt, revision } = keys[0]
    return {
      channel,
      revision,
      async retained() {
        const latest = await service.keys(grant)
        return (
          !!revision &&
          latest.length === 1 &&
          matches(latest[0], scope) &&
          latest[0].revision === revision &&
          latest[0].publicKey === publicKey &&
          latest[0].expiresAt === expiresAt
        )
      },
      current: () =>
        admitted() &&
        live(scope, channel, signal) &&
        channel.enrolledKey === publicKey &&
        expiresAt > Date.now(),
    }
  }
  const read: Services['read'] = async (grant, q, signal) => {
    if (!matches(grant, { ...q.target, accountId: q.accountId })) return null
    const route = await open(
      grant,
      signal,
      q.kind === 'agents.list' || q.kind === 'node.list'
        ? 'discover'
        : 'agent.open'
    )
    if (!route || !route.current()) return null
    const reply = await route.channel.request(
      'arcforge.inventory.read',
      q,
      signal
    )
    return reply && (await route.retained()) && route.current() ? reply : null
  }
  return {
    ...openClawSystems(open, service.systemPolicy),
    keys: service.keys.bind(service),
    read,
    // Invoke once for a committed dispatch. Only confirmRename can mark Applied.
    async dispatch(grant: Access, op: Operation, signal: AbortSignal) {
      const c = op.change
      if (
        !permits(
          grant,
          { ...c.target, accountId: c.accountId, actorId: c.actorId },
          'agent.edit'
        ) ||
        !grant.capabilities.includes('agent.open') ||
        grant.grantRevision !== c.grantRevision ||
        !Number.isSafeInteger(c.expiresAt) ||
        c.expiresAt > grant.expiresAt ||
        c.expiresAt <= Date.now() ||
        !c.operationId
      )
        return null
      const route = await open(grant, signal, 'agent.edit')
      if (!route) return null
      if (!route.current() || Date.now() >= c.expiresAt) return null
      const receipt = await route.channel.request(
        op.picture ? 'arcforge.inventory.picture' : 'arcforge.inventory.rename',
        { operationId: c.operationId, enrollmentRevision: route.revision },
        signal
      )
      if (
        !receipt ||
        receipt.operationId !== c.operationId ||
        !(await route.retained()) ||
        !route.current() ||
        Date.now() >= c.expiresAt
      )
        return null
      return receipt
    },
  }
}
