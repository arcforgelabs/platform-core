import { generateKeyPairSync, sign } from 'node:crypto'
import { expect, it } from 'vitest'
import { identity as fields, signedReader } from '../customize/signed'
import type { Access } from '../pg/access'
import { connectorBindings } from './connector-bindings'
import { gatewayConsole } from './console'

it('uses enrolled evidence for both surfaces and discards an in-flight revocation or rotated key', async () => {
  const identity = {
    uid: 'u',
    name: 'User',
    email: 'user@example.test',
    orgs: [],
  }
  const controller = new AbortController()
  const host = { computerId: 'box', gatewayId: 'g', generation: 4 }
  const target = {
    ...host,
    scope: 'agent' as const,
    agentId: 'a',
    upstreamAgentId: 'writer',
  }
  const accountId = 'c00001'
  const grant: Access = {
    ...host,
    version: 1,
    accountId,
    actorId: identity.uid,
    organisationRole: 'member',
    capabilities: ['discover', 'agent.open'],
    grantRevision: 'r',
    expiresAt: Date.now() + 60000,
  }
  const pair = generateKeyPairSync('ed25519')
  const enrollment = {
    ...host,
    accountId,
    publicKey: pair.publicKey.export({ format: 'jwk' }).x!,
    expiresAt: grant.expiresAt,
  }
  let keys = [enrollment],
    grants = [grant],
    customize = false,
    reads = 0
  let interrupt = () => {}
  const bindings = connectorBindings(identity, accountId, controller.signal, {
    enabled: () => true,
    customizeEnabled: () => customize,
    access: { visible: async () => grants },
    registry: async () => [
      {
        inventory_revision: 'i',
        agent_id: 'a',
        upstream_agent_id: 'writer',
        node_id: null,
      },
    ],
    verifiedRoutes: async () => [],
    keys: async () => keys,
    async read(g, q, signal) {
      expect(g.actorId).toBe(identity.uid)
      expect(signal).toBe(controller.signal)
      reads++
      const body = JSON.stringify(
        q.kind === 'agents.list'
          ? { agents: [{ id: 'writer' }, { id: 'unclaimed' }] }
          : q.kind === 'node.list'
            ? { nodes: [] }
            : { name: 'Writer' }
      )
      const observedAt = Date.now()
      const signature = sign(
        null,
        Buffer.from(
          JSON.stringify([
            'customize.read.v1',
            q.kind,
            q.challenge,
            ...fields(q),
            observedAt,
            'v1',
            body,
          ])
        ),
        pair.privateKey
      ).toString('base64url')
      interrupt()
      return { observedAt, body, revision: 'v1', signature }
    },
  })
  const api = gatewayConsole({ enabled: true, ...bindings.gateways })
  const list = async () => (await api.list(identity, accountId)).agents
  const profile = async () =>
    signedReader(bindings.customize.source).profile?.({
      version: 1,
      accountId,
      target,
    })
  expect(await list()).toEqual([
    expect.objectContaining({ agentId: 'a', canOpen: false }),
  ])
  expect(await profile()).toBeUndefined()
  customize = true
  expect(await profile()).toMatchObject({ data: { name: 'Writer' } })
  expect(await bindings.customize.inventory(grant)).toMatchObject([
    { agents: [{ agentId: 'a' }] },
  ])
  const before = reads
  keys = [enrollment, enrollment]
  expect(await list()).toEqual([])
  keys = [{ ...enrollment, generation: 5 }]
  expect(await list()).toEqual([])
  expect(reads).toBe(before)
  keys = [enrollment]
  interrupt = () => {
    keys = [
      {
        ...enrollment,
        publicKey: generateKeyPairSync('ed25519').publicKey.export({
          format: 'jwk',
        }).x!,
      },
    ]
  }
  expect(await profile()).toBeUndefined()
  keys = [enrollment]
  interrupt = () => {
    grants = []
  }
  expect(await list()).toEqual([])
  grants = [grant]
  interrupt = () => controller.abort()
  expect(await profile()).toBeUndefined()
  expect(await list()).toEqual([])
})
