import { generateKeyPairSync } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { signedReader, type SignedSource } from '../customize/signed'
import { readDiscovery } from './discovery'
import { signedDiscovery } from './signed-discovery'

it('authenticates each host observation and strips private inventory before transmission', async () => {
  const pair = generateKeyPairSync('ed25519')
  const key = pair.publicKey.export({ format: 'jwk' }).x!
  const now = Date.now()
  const computer = { computerId: 'box', gatewayId: 'gateway', generation: 3 }
  const host = { ...computer, accountId: 'acct' }
  const agent = { ...computer, agentId: 'stable', upstreamAgentId: 'writer' }
  const snapshot = {
    version: 1 as const,
    accountId: host.accountId,
    computer,
    agents: [agent],
    inventoryRevision: 'r',
    pairedNodeIds: ['a', 'b'],
  }
  const auth = {
    ...host,
    actorId: 'user',
    grantRevision: 'rev',
    online: true,
    expiresAt: now + 1000,
    agents: [agent],
    capabilities: ['discover', 'agent.open'],
  }
  const reports = {
    'agents.list': { agents: [{ id: 'writer', workspace: 'private' }] },
    'node.list': {
      nodes: [
        { nodeId: 'a', paired: true },
        { nodeId: 'b', paired: false },
      ],
    },
    'skills.status': {
      agentId: 'writer',
      skills: [
        {
          skillKey: 'team:private',
          blockedByAllowlist: false,
          blockedByAgentFilter: false,
          modelVisible: true,
        },
        {
          skillKey: 'x',
          blockedByAllowlist: false,
          blockedByAgentFilter: false,
          modelVisible: true,
          eligible: true,
          disabled: false,
          bundled: true,
          missing: {
            env: ['private'],
            bins: [],
            anyBins: [],
            os: [],
            config: [],
          },
        },
      ],
    },
    'plugins.list': {
      plugins: [
        {
          id: 'plugin',
          installed: true,
          enabled: true,
          origin: 'bundled',
          runtime: { state: 'active', error: 'private' },
        },
      ],
    },
    'profile.read': { entries: { writer: {} } },
  }
  let revoke = false
  // Load the real plugin only during tests. The UI build is self-contained.
  const { signedInventory } = await vi.importActual<{
    signedInventory(
      port: {
        current(): typeof auth
        now(): number
        snapshot(
          kind: keyof typeof reports,
          params: { agentId?: string }
        ): Promise<{ observedAt: number; revision: string; value: unknown }>
      },
      key: typeof pair.privateKey
    ): Pick<SignedSource, 'read'>
  }>('../../../extensions/connector/src/signed-inventory')
  const connector = signedInventory(
    {
      current: () => auth,
      now: () => now,
      snapshot: async (kind, params) => {
        if (kind === 'skills.status') expect(params.agentId).toBe('writer')
        if (revoke) auth.capabilities = []
        return { value: reports[kind], observedAt: now, revision: 'r' }
      },
    },
    pair.privateKey
  )
  const source: SignedSource = {
    key: async () => key,
    now: () => now,
    read: async (q) => {
      const reply = await connector.read(q)
      expect(reply?.body ?? '').not.toContain('private')
      return reply
    },
  }
  const read = (s: SignedSource) =>
    readDiscovery(snapshot, { ...signedDiscovery(s), now: s.now })
  const result = await read(source)
  expect(result?.inventory.pairedNodeIds).toEqual(['a'])
  expect(result?.inventory.agents).toEqual([agent])
  const req = { version: 1 as const, accountId: host.accountId }
  const reader = signedReader(source)
  expect(
    await reader.profile?.({ ...req, target: { ...agent, scope: 'agent' } })
  ).toMatchObject({ revision: 'r', data: { name: '' } })
  expect(
    (
      await reader.plugins?.({
        ...req,
        target: { ...computer, scope: 'gateway' },
      })
    )?.data[0].status
  ).toBe('loaded')
  expect(
    (await reader.skills?.({ ...req, target: { ...agent, scope: 'agent' } }))
      ?.data[0].missingRequirements
  ).toBe(1)
  expect(
    await read({
      ...source,
      read: (q) => connector.read({ ...q, challenge: 'replayed' }),
    })
  ).toBeNull()
  expect(await read({ ...source, key: async () => null })).toBeNull()
  auth.generation++
  expect(await read(source)).toBeNull()
  auth.generation--
  revoke = true
  expect(await read(source)).toBeNull()
})
