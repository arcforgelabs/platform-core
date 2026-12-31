import type { Access, Host, Inventory, Target } from './contracts'

// Resolve through current Access and Gateways evidence on each read/attempt.
// Discovery is a prerequisite. The caller also checks the specific operation.
export type Scope = { access: Access; inventory: Inventory }

function sameHost(a: Host, b: Host) {
  return (
    a.computerId === b.computerId &&
    a.gatewayId === b.gatewayId &&
    a.generation === b.generation
  )
}

export function visible(
  scope: Scope | null,
  account: string,
  uid: string,
  target: Target,
  now: number
) {
  if (!scope) return false
  const { access, inventory } = scope
  if (
    access.version !== 1 ||
    inventory.version !== 1 ||
    access.accountId !== account ||
    inventory.accountId !== account ||
    access.actorId !== uid ||
    !access.grantRevision ||
    !Number.isSafeInteger(access.expiresAt) ||
    access.expiresAt <= now ||
    !access.capabilities.includes('discover') ||
    !target.computerId ||
    !target.gatewayId ||
    !Number.isSafeInteger(target.generation) ||
    target.generation < 1 ||
    !sameHost(access, target) ||
    !sameHost(inventory.computer, target)
  )
    return false
  switch (target.scope) {
    case 'gateway':
      return true
    case 'node':
      return !!target.nodeId && inventory.pairedNodeIds.includes(target.nodeId)
    case 'agent': {
      const matches = inventory.agents.filter(
        (a) =>
          a.agentId === target.agentId ||
          a.upstreamAgentId === target.upstreamAgentId
      )
      return (
        !!target.agentId &&
        !!target.upstreamAgentId &&
        matches.length === 1 &&
        sameHost(matches[0], target) &&
        matches[0].agentId === target.agentId &&
        matches[0].upstreamAgentId === target.upstreamAgentId
      )
    }
    default:
      return false
  }
}
