// Request adapter for the release-owned routes. Identity is supplied by the
// authenticated Worker. Client inputs only select an account and target.
import type { Identity } from '../access'
import { type Access, type accessShadow, permits } from '../pg/access'
import { agentLink, systems } from './systems'

type Args = Parameters<typeof systems>
type Agent = Parameters<typeof agentLink>[1]
type Evidence = {
  inventory: Args[0]['inventory'][number]
  runtime: Args[0]['runtime'][number] | null
  samples: Args[1]
  backups: Args[2]
  permits: Args[3]
  // Only set after verifying exact-link support for the current generation.
  origin: string | null
}
type Services = {
  enabled: boolean
  access: Pick<ReturnType<typeof accessShadow>, 'visible'>
  // Scoped query plus runtime read, with paired-node policy and host-specific
  // capabilities from the same account, actor and revision. Never raw reports.
  load(grant: Access): Promise<Evidence | null>
}
export function gatewayConsole({ enabled, access, load }: Services) {
  async function read(identity: Identity, accountId: string, selector?: Agent) {
    if (enabled !== true) throw new Error('unavailable')
    const actorId = identity.uid
    const grants = await access.visible(identity, accountId)
    const gathered = await Promise.all(
      grants.map(async (grant) => {
        const { computerId, gatewayId, generation } = grant
        const target = { accountId, actorId, computerId, gatewayId, generation }
        if (
          grants.filter((g) => g.computerId === computerId).length !== 1 ||
          !permits(grant, target, 'discover') ||
          (selector &&
            (selector.computerId !== computerId ||
              selector.gatewayId !== gatewayId))
        )
          return null
        const evidence = await load(grant)
        if (!evidence) return null
        const { inventory, runtime } = evidence
        const same = (h: typeof inventory.computer) =>
          h.computerId === computerId &&
          h.gatewayId === gatewayId &&
          h.generation === generation
        if (
          inventory.accountId !== accountId ||
          !same(inventory.computer) ||
          (runtime && (runtime.accountId !== accountId || !same(runtime)))
        )
          return null
        return { grant, evidence }
      })
    )
    // One fresh Access read after discovery closes the asynchronous window.
    // Drop changed hosts and intersect capabilities before projecting data.
    const refreshed = await access.visible(identity, accountId)
    const valid = gathered.flatMap((entry) => {
      if (!entry) return []
      const { grant: prior, evidence } = entry
      const matches = refreshed.filter((g) => g.computerId === prior.computerId)
      if (matches.length !== 1) return []
      const current = matches[0]
      if (
        current.grantRevision !== prior.grantRevision ||
        current.organisationRole !== prior.organisationRole ||
        !permits(current, prior, 'discover') ||
        !permits(prior, current, 'discover')
      )
        return []
      const grant = {
        ...current,
        expiresAt: Math.min(current.expiresAt, prior.expiresAt),
        capabilities: current.capabilities.filter((c) =>
          prior.capabilities.includes(c)
        ),
      }
      const canOpen = !!evidence.origin && permits(grant, prior, 'agent.open')
      return [{ grant, evidence, canOpen }]
    })
    const read = {
      enabled,
      actorId,
      accountId,
      grants: valid.map((e) => e.grant),
      inventory: valid.map((e) => e.evidence.inventory),
      runtime: valid.flatMap((e) =>
        e.evidence.runtime ? [e.evidence.runtime] : []
      ),
      now: Date.now(),
    }
    return { read, valid }
  }
  return {
    async list(
      identity: Identity,
      accountId: string,
      search = '',
      inspect = false
    ) {
      const { read: scope, valid } = await read(identity, accountId)
      const machines = valid.flatMap(({ grant, evidence }) =>
        systems(
          {
            ...scope,
            grants: [grant],
            inventory: [evidence.inventory],
            runtime: evidence.runtime ? [evidence.runtime] : [],
          },
          evidence.samples,
          evidence.backups,
          evidence.permits,
          search
        )
      )
      const listed = new Set(machines.map((row) => row.target.computerId))
      const agents = machines.flatMap((row) =>
        row.agents.map((agent) => ({
          ...agent,
          label: agent.upstreamAgentId,
          // Inspecting an enrolled agent needs its grant, not a browser origin.
          ...(inspect && {
            canInspect: valid.some(
              (e) =>
                e.grant.computerId === agent.computerId &&
                permits(e.grant, e.grant, 'agent.open')
            ),
          }),
          canOpen: valid.some(
            (e) => e.grant.computerId === agent.computerId && e.canOpen
          ),
        }))
      )
      return {
        accountId,
        actorId: identity.uid,
        grantRevision: JSON.stringify(
          valid
            .filter((e) => listed.has(e.grant.computerId))
            .map((e) => e.grant.grantRevision)
        ),
        agents,
        machines,
      }
    },
    async resolve(identity: Identity, accountId: string, selector: Agent) {
      if (selector?.scope !== 'agent') return { code: 'invalid' } as const
      const { read: scope, valid } = await read(identity, accountId, selector)
      if (valid.length !== 1) return { code: 'not_found' } as const
      const { evidence, canOpen } = valid[0]
      const { computerId, gatewayId, generation } = evidence.inventory.computer
      const host = { computerId, gatewayId, generation, nodeId: null }
      if (!evidence.permits(host, 'discover'))
        return { code: 'not_found' } as const
      return agentLink(scope, selector, () =>
        canOpen ? evidence.origin : null
      )
    },
  }
}
