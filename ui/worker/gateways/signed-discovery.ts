import { verifyInventory, type SignedSource } from '../customize/signed'
import type { GatewaySources } from './evidence'

// Scope the transport to the authenticated actor before constructing it.
// A failed proof cannot become a valid empty runtime or pairing report.
export function signedDiscovery(
  source: SignedSource
): Pick<GatewaySources, 'list' | 'pairings'> {
  type Host = Parameters<GatewaySources['list']>[0]
  async function read(host: Host, kind: 'agents.list' | 'node.list') {
    const { accountId, computerId, gatewayId, generation } = host
    try {
      return await verifyInventory(source, {
        version: 1,
        accountId,
        kind,
        target: { scope: 'gateway', computerId, gatewayId, generation },
      })
    } catch {
      return undefined
    }
  }
  return {
    async list(host) {
      const report = await read(host, 'agents.list')
      return {
        ...host,
        observedAt: report?.observedAt ?? -1,
        value: report?.reply,
      }
    },
    async pairings(host) {
      const report = await read(host, 'node.list')
      const reply = report?.reply
      const invalid = { ...host, observedAt: -1, value: [] }
      if (
        !report ||
        !reply ||
        typeof reply !== 'object' ||
        !('nodes' in reply) ||
        !Array.isArray(reply.nodes) ||
        reply.nodes.length > 4096
      )
        return invalid
      const value = []
      for (const node of reply.nodes) {
        if (!node || typeof node.nodeId !== 'string' || !node.nodeId.trim())
          return invalid
        value.push({ ...host, nodeId: node.nodeId })
      }
      return { ...host, observedAt: report.observedAt, value }
    },
  }
}
