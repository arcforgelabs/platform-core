import { expect, it } from 'vitest'
import { readDiscovery } from './discovery'

it('keeps legacy candidates private, binds nodes to a generation and never guesses a default', async () => {
  const host = {
    accountId: 'a',
    computerId: 'box',
    gatewayId: 'gw',
    generation: 2,
  }
  const snapshot = {
    version: 1 as const,
    accountId: 'a',
    computer: host,
    inventoryRevision: 'r',
    agents: [],
    pairedNodeIds: ['node', 'old', 'dup'],
  }
  const node = { ...host, nodeId: 'node' }
  const duplicate = { ...node, nodeId: 'dup' }
  const evidence = { ...host, observedAt: 1 }
  const source = {
    list: async () => ({
      ...evidence,
      value: { agents: [{ id: 'writer', name: 'Main' }] },
    }),
    pairings: async () => ({
      ...evidence,
      value: [
        node,
        { ...node, nodeId: 'old', generation: 1 },
        duplicate,
        duplicate,
      ],
    }),
    now: () => 180000,
  }
  const single = await readDiscovery(snapshot, source)
  expect(single?.inventory.agents).toEqual([])
  expect(single?.inventory.pairedNodeIds).toEqual(['node'])
  expect(single?.review.legacyCandidate).toBe('writer')
  const siblings = {
    ...source,
    list: async () => ({
      ...evidence,
      value: { agents: [{ id: 'main' }, { id: 'writer' }] },
    }),
  }
  expect(
    (await readDiscovery(snapshot, siblings))?.review.legacyCandidate
  ).toBeNull()
  const writer = { ...host, agentId: 'a2', upstreamAgentId: 'writer' }
  const matched = await readDiscovery(
    { ...snapshot, agents: [writer] },
    siblings
  )
  expect(matched?.inventory.agents).toMatchObject([
    { agentId: 'a2', upstreamAgentId: 'writer' },
  ])
  expect(matched?.review.unresolvedUpstreamIds).toEqual(['main'])
  expect(
    await readDiscovery(snapshot, { ...source, now: () => 180001 })
  ).toBeNull()
  expect(
    await readDiscovery(snapshot, {
      ...source,
      list: async () => ({
        ...evidence,
        accountId: 'b',
        value: { agents: [] },
      }),
    })
  ).toBeNull()
})
