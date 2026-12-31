import type { Identity } from '../access'
import { visibleAgents } from '../gateways/inventory'
import type { accessShadow } from '../pg/access'
import type { Audience } from './store'

type Inventory = Parameters<typeof visibleAgents>[0]['inventory']

// Invoke only after the shared account route verifies membership. Resolve
// the inventory on every fetch and receipt, including a retried PUT.
export function inboxAudience(
  access: Pick<ReturnType<typeof accessShadow>, 'visible'>,
  identity: Identity,
  accountId: string,
  discover: () => Promise<Inventory>
) {
  return async () => {
    const grants = await access.visible(identity, accountId)
    const inventory = grants.length ? await discover() : []
    const now = Date.now()
    const agents = visibleAgents({
      enabled: true,
      actorId: identity.uid,
      accountId,
      now,
      grants,
      inventory,
    })
    const visible: Audience[] = []
    for (const g of grants) {
      if (
        g.actorId !== identity.uid ||
        g.accountId !== accountId ||
        !g.capabilities.includes('discover') ||
        !(g.expiresAt > now) ||
        !g.grantRevision ||
        grants.filter((other) => other.computerId === g.computerId).length !== 1
      )
        continue
      const rows = inventory.filter(
        (i) =>
          i.version === 1 &&
          i.accountId === accountId &&
          i.computer.computerId === g.computerId
      )
      if (
        rows.length !== 1 ||
        !rows[0].inventoryRevision ||
        rows[0].computer.gatewayId !== g.gatewayId ||
        rows[0].computer.generation !== g.generation
      )
        continue
      visible.push({
        accountId,
        recipient: identity.uid,
        computerId: g.computerId,
        gatewayId: g.gatewayId,
        generation: g.generation,
        grantRevision: g.grantRevision,
        expiresAt: g.expiresAt,
        agents: agents.filter((a) => a.computerId === g.computerId),
      })
    }
    return { accountId, recipient: identity.uid, grants: visible }
  }
}
