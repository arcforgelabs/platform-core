import type { ConsoleDb } from '../db'
import { permits, type Access } from '../pg/access'
import type { gatewayConsole } from './console'
import { readDiscovery } from './discovery'

type Load = Parameters<typeof gatewayConsole>[0]['load']
type Evidence = NonNullable<Awaited<ReturnType<Load>>>
type Host = Pick<
  Access,
  'accountId' | 'computerId' | 'gatewayId' | 'generation'
>
type Binding = Host & { inventoryRevision: string }
type Attestation = Binding & {
  origin: string
  exactAgentLinks: boolean
  observedAt: number
  expiresAt: number
}

// Only inject authenticated transports and the authoritative routing registry.
// A runtime-reported hostname cannot establish ownership of a browser origin.
export type GatewaySources = Omit<
  Parameters<typeof readDiscovery>[1],
  'now'
> & {
  verifiedRoutes(binding: Binding): Promise<readonly Attestation[]>
  systems?(
    grant: Access,
    pairedNodeIds: readonly string[]
  ): Promise<Pick<Evidence, 'samples' | 'backups' | 'permits'>>
}

function verifiedOrigin(binding: Binding, routes: readonly Attestation[]) {
  if (routes.length !== 1) return null
  const r = routes[0]
  const now = Date.now()
  if (
    r.accountId !== binding.accountId ||
    r.computerId !== binding.computerId ||
    r.gatewayId !== binding.gatewayId ||
    r.generation !== binding.generation ||
    r.inventoryRevision !== binding.inventoryRevision ||
    r.exactAgentLinks !== true ||
    !Number.isSafeInteger(r.observedAt) ||
    r.observedAt < 0 ||
    r.observedAt > now ||
    now - r.observedAt >= 180000 ||
    !Number.isSafeInteger(r.expiresAt) ||
    r.expiresAt <= now
  )
    return null
  try {
    const url = new URL(r.origin)
    return url.protocol === 'https:' && url.origin === r.origin
      ? r.origin
      : null
  } catch {
    return null
  }
}

// One statement for a consistent snapshot, including hosts without claims.
// Bind all four keys even on the private system connection.
const registry = `WITH host AS (
 SELECT * FROM gateway_hosts
 WHERE account_id=? AND computer_id=? AND gateway_id=? AND generation=?
)
SELECT inventory_revision, agent_id, upstream_agent_id, NULL AS node_id
FROM host LEFT JOIN gateway_agents USING(account_id,computer_id,gateway_id,generation)
UNION ALL
SELECT inventory_revision, NULL, NULL, node_id
FROM host JOIN gateway_machines USING(account_id,computer_id,gateway_id,generation)
WHERE node_id IS NOT NULL
ORDER BY agent_id, node_id`

type Row = {
  inventory_revision: string
  agent_id: string | null
  upstream_agent_id: string | null
  node_id: string | null
}

// Construct only in the trusted composition root with an uncached private
// registry reader. The console loader has no general database capability.
export function gatewayRegistry(db: Pick<ConsoleDb, 'prepare'>) {
  return async (grant: Access) => {
    if (!permits(grant, grant, 'discover')) return []
    const { accountId, computerId, gatewayId, generation } = grant
    const { results } = await db
      .prepare(registry)
      .bind(accountId, computerId, gatewayId, generation)
      .all<Row>()
    return results
  }
}

export function gatewayEvidence(
  registryRead: ReturnType<typeof gatewayRegistry>,
  source: GatewaySources
): Load {
  return async (grant) => {
    const {
      accountId,
      computerId,
      gatewayId,
      generation,
      actorId,
      grantRevision,
    } = grant
    if (
      ![accountId, computerId, gatewayId, actorId, grantRevision].every(
        (id) => typeof id === 'string' && id.trim()
      ) ||
      !permits(grant, grant, 'discover')
    )
      return null
    const computer = { computerId, gatewayId, generation }
    const read = () => registryRead(grant)
    const rows = await read()
    const inventoryRevision = rows[0]?.inventory_revision
    if (!inventoryRevision || !permits(grant, grant, 'discover')) return null
    const binding = Object.freeze({ accountId, ...computer, inventoryRevision })
    const discovery = await readDiscovery(
      {
        version: 1,
        accountId,
        computer,
        inventoryRevision,
        agents: rows.flatMap((row) =>
          row.agent_id && row.upstream_agent_id
            ? [
                {
                  ...computer,
                  agentId: row.agent_id,
                  upstreamAgentId: row.upstream_agent_id,
                },
              ]
            : []
        ),
        pairedNodeIds: rows.flatMap((row) =>
          row.node_id ? [row.node_id] : []
        ),
      },
      {
        list: (host, method) => source.list(host, method),
        pairings: (host) => source.pairings(host),
        now: Date.now,
      }
    )
    if (!discovery || !permits(grant, grant, 'discover')) return null
    const [routes, details] = await Promise.all([
      permits(grant, grant, 'agent.open')
        ? Promise.resolve()
            .then(() => source.verifiedRoutes(binding))
            .catch(() => [])
        : [],
      source.systems?.(grant, discovery.inventory.pairedNodeIds),
    ])
    // No transaction spans remote calls. Reject even an unversioned change
    // to a stable claim or pairing during discovery.
    if (
      JSON.stringify(rows) !== JSON.stringify(await read()) ||
      !permits(grant, grant, 'discover')
    )
      return null
    const { inventory, runtime } = discovery
    return {
      inventory,
      runtime,
      samples: details?.samples ?? [],
      backups: details?.backups ?? [],
      permits(target, action) {
        return (
          target.computerId === computerId &&
          target.gatewayId === gatewayId &&
          target.generation === generation &&
          permits(grant, grant, 'discover') &&
          Date.now() - runtime.observedAt < 180000 &&
          (details
            ? details.permits(target, action)
            : target.nodeId === null && action === 'discover')
        )
      },
      // Recheck expiry after the console's second Access read.
      get origin() {
        return verifiedOrigin(binding, routes)
      },
    }
  }
}
