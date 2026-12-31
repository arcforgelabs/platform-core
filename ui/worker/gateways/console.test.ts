import { expect, it } from 'vitest'
import type { Access } from '../pg/access'
import { gatewayConsole } from './console'

it('drops changed grants after discovery and resolves a fresh selection on every click', async () => {
  const identity = {
    uid: 'u',
    name: 'User',
    email: 'user@example.test',
    orgs: [],
  }
  const host = { computerId: 'box', gatewayId: 'gateway', generation: 2 }
  const grant: Access = {
    ...host,
    version: 1,
    actorId: identity.uid,
    accountId: 'org',
    grantRevision: 'g',
    organisationRole: 'member',
    capabilities: ['discover', 'agent.open'],
    expiresAt: Date.now() + 60000,
  }
  const agent = { ...host, upstreamAgentId: 'writer', agentId: 'two' }
  let grants = [grant],
    revoke = false,
    loads = 0
  const api = gatewayConsole({
    enabled: true,
    access: { visible: async () => grants },
    load: async () => {
      loads++
      if (revoke) grants = []
      return {
        inventory: {
          version: 1,
          accountId: 'org',
          computer: host,
          inventoryRevision: 'i',
          agents: [agent],
        },
        runtime: {
          ...host,
          accountId: 'org',
          observedAt: Date.now(),
          ids: ['writer'],
        },
        samples: [],
        backups: [],
        permits: () => true,
        origin: 'https://gateway.example',
      }
    },
  })
  const target = { ...agent, scope: 'agent' } as const
  expect((await api.list(identity, 'org')).agents).toEqual([
    { ...agent, label: 'writer', canOpen: true },
  ])
  expect(await api.resolve(identity, 'org', target)).toEqual({
    href: 'https://gateway.example/new?agent=writer',
  })
  revoke = true
  expect(await api.resolve(identity, 'org', target)).toEqual({
    code: 'not_found',
  })
  expect((await api.list(identity, 'org')).machines).toEqual([])
  expect(loads).toBe(3)
})
