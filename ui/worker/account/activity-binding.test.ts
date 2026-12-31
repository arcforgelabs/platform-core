import { expect, it } from 'vitest'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory } from '../keycloak'
import type { ActivityBinding } from './activity-binding'

it('serves only authorized local agent sessions and drops a revoked read before returning it', async () => {
  const accountId = 'c00001',
    viewer = 'member',
    now = Date.now()
  const computer = { computerId: 'studio', gatewayId: 'pair', generation: 2 }
  const target = {
    ...computer,
    scope: 'agent',
    agentId: 'stable',
    upstreamAgentId: 'private',
  } as const
  const access = {
    version: 1 as const,
    accountId,
    actorId: viewer,
    organisationRole: 'member' as const,
    grantRevision: 'r1',
    expiresAt: now + 60000,
    ...computer,
    capabilities: ['discover' as const],
  }
  const inventory = {
    version: 1 as const,
    accountId,
    computer,
    agents: [target],
    pairedNodeIds: [],
    observedAt: now,
    inventoryRevision: 'v1',
  }
  let revoked = false,
    revokeDuring = false,
    allowed = true
  const service: ActivityBinding = {
    async permission(id, uid) {
      if (revoked || uid !== viewer || id !== accountId) return null
      return {
        accountId,
        viewer,
        revision: '1',
        members: [viewer],
        agents: [{ name: 'Studio', target, scope: { access, inventory } }],
      }
    },
    async observations() {
      if (revokeDuring) revoked = true
      const row = {
        accountId,
        target,
        sessionId: 's1',
        actor: { kind: 'member' as const, uid: viewer },
        lastActivity: now - 1,
        retainedUntil: now + 60000,
        status: 'running' as const,
        currentUntil: now + 60000,
        prompt: 'private',
      }
      return {
        accountId,
        viewer,
        revision: '1',
        observedAt: now,
        sessions: [
          row,
          { ...row, sessionId: 's2', target: { ...target, generation: 1 } },
          { ...row, sessionId: 's3', actor: { kind: 'member', uid: 'hidden' } },
        ],
      }
    },
  }
  const env = {
    CONSOLE_ORIGIN: 'https://console.example',
    CLAWS: { get: async () => null },
    ARC_FORGE_ACTIVITY: service,
  } as unknown as Env
  const directory = {
    accountsOf: async () => [
      { id: accountId, name: 'Example', role: 'member' },
    ],
    roleOf: async () => (allowed ? 'member' : null),
  } as unknown as AccountsDirectory
  const get = (path: string) =>
    handleApi(new Request(env.CONSOLE_ORIGIN + path), env, {
      directory,
      verify: async () => ({
        uid: viewer,
        name: 'User',
        email: 'user@example.test',
        orgs: [],
      }),
    })
  const path =
    '/api/accounts/' +
    accountId +
    '/session-activity?person=member&from=' +
    (now - 1000) +
    '&until=' +
    now
  expect(await (await get('/api/me')).json()).toMatchObject({
    accountFeatures: {
      [accountId]: { activity: { agents: [{ id: 'stable', name: 'Studio' }] } },
    },
  })
  const page = await (await get(path)).json()
  expect(page).toMatchObject({
    total: 1,
    present: [viewer],
    sessions: [{ agentId: 'stable', sessionId: 's1' }],
  })
  expect(JSON.stringify(page)).not.toMatch(/private|hidden/)
  revokeDuring = true
  expect((await get(path)).status).toBe(503)
  expect(await (await get('/api/me')).json()).not.toHaveProperty(
    'accountFeatures'
  )
  allowed = false
  expect((await get(path)).ok).toBe(false)
})
