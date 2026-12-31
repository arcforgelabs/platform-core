import type { Identity } from '../access'
import type { ConsolePilot } from '../console-pilot'
import type { SignedSource } from '../customize/signed'
import { permits, type Access } from '../pg/access'
import { gatewayEvidence, type GatewaySources } from './evidence'
import { signedDiscovery } from './signed-discovery'

type Query = Parameters<SignedSource['key']>[0]
type Enrollment = Pick<
  Access,
  'accountId' | 'computerId' | 'gatewayId' | 'generation'
> & {
  publicKey: string
  expiresAt: number
}
type Bindings = Pick<GatewaySources, 'systems' | 'verifiedRoutes'> & {
  enabled(accountId: string): boolean
  customizeEnabled?(accountId: string): boolean
  access: ConsolePilot['gateways']['access']
  registry: Parameters<typeof gatewayEvidence>[0]
  // Independent of the connector response. Require a unique current enrollment.
  keys(grant: Access): Promise<readonly Enrollment[]>
  read(
    grant: Access,
    query: Parameters<SignedSource['read']>[0],
    signal: AbortSignal
  ): ReturnType<SignedSource['read']>
}

// One authenticated request only. Do not share across actors or cache channels.
export function connectorBindings(
  identity: Identity,
  accountId: string,
  signal: AbortSignal,
  services: Bindings
) {
  const actorId = identity.uid
  const enabled = (id: string) =>
    !!actorId &&
    identity.uid === actorId &&
    id === accountId &&
    !signal.aborted &&
    services.enabled(id) === true
  const customizeEnabled = (id: string) =>
    enabled(id) && services.customizeEnabled?.(id) === true
  // Coalesce simultaneous roster and pairing checks, never reuse a completed decision.
  let pending: ReturnType<typeof services.access.visible> | undefined
  async function visible(user: Identity, id: string) {
    if (!enabled(id) || user.uid !== actorId) return []
    pending ??= services.access.visible(identity, id).finally(() => {
      pending = undefined
    })
    const grants = await pending
    return enabled(id) ? grants : []
  }
  async function resolve(query: Query, capability: string) {
    if (
      query.version !== 1 ||
      !enabled(query.accountId) ||
      (capability === 'agent.open' && !customizeEnabled(query.accountId))
    )
      return null
    const grants = await visible(identity, accountId)
    const candidates = grants.filter(
      (g) => g.computerId === query.target.computerId
    )
    if (candidates.length !== 1) return null
    const grant = candidates[0]
    const target = { ...query.target, accountId, actorId }
    if (!grant.grantRevision || !permits(grant, target, capability)) return null
    const keys = await services.keys(grant)
    if (
      keys.length !== 1 ||
      (capability === 'agent.open' && !customizeEnabled(query.accountId)) ||
      !enabled(accountId) ||
      !permits(grant, target, capability)
    )
      return null
    const k = keys[0]
    if (
      k.accountId !== accountId ||
      k.computerId !== target.computerId ||
      k.gatewayId !== target.gatewayId ||
      k.generation !== target.generation ||
      !Number.isSafeInteger(k.expiresAt) ||
      k.expiresAt <= Date.now() ||
      !/^[A-Za-z0-9_-]{43}$/.test(k.publicKey)
    )
      return null
    return { grant, key: k.publicKey }
  }
  function signed(expected?: Access): SignedSource {
    const same = (g: Access) =>
      !expected ||
      (g.grantRevision === expected.grantRevision &&
        g.generation === expected.generation &&
        g.computerId === expected.computerId &&
        g.gatewayId === expected.gatewayId &&
        g.actorId === expected.actorId &&
        g.accountId === expected.accountId)
    return {
      now: Date.now,
      async key(query) {
        const entry = await resolve(
          query,
          query.target.scope === 'agent' ? 'agent.open' : 'discover'
        )
        return entry && same(entry.grant) ? entry.key : null
      },
      async read(query) {
        const capability =
          query.kind === 'agents.list' || query.kind === 'node.list'
            ? 'discover'
            : 'agent.open'
        const prior = await resolve(query, capability)
        if (!prior || !same(prior.grant)) return null
        const report = await services.read(prior.grant, query, signal)
        if (!report || !enabled(accountId)) return null
        const after = await resolve(query, capability)
        return after &&
          same(after.grant) &&
          after.key === prior.key &&
          after.grant.grantRevision === prior.grant.grantRevision
          ? report
          : null
      },
    }
  }
  const load: ConsolePilot['gateways']['load'] = async (grant) => {
    if (!enabled(grant.accountId) || grant.actorId !== actorId) return null
    const read = gatewayEvidence(services.registry, {
      ...signedDiscovery(signed(grant)),
      verifiedRoutes: (binding) => services.verifiedRoutes(binding),
      systems: services.systems?.bind(services),
    })
    const result = await read(grant)
    return enabled(accountId) ? result : null
  }
  return {
    gateways: { access: { visible }, load },
    customize: {
      enabled: customizeEnabled,
      grants: visible,
      async inventory(grant: Access) {
        const evidence = await load(grant)
        return evidence ? [evidence.inventory] : []
      },
      source: signed(),
      publicIds: new Set<string>(),
    },
  } satisfies Pick<ConsolePilot, 'gateways' | 'customize'>
}
