import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { customizeRoute } from './route'
import type { SignedSource } from './signed'

const pair = generateKeyPairSync('ed25519')
const key = pair.publicKey.export({ format: 'jwk' }).x!
function signature(fields: (string | number)[]) {
  return sign(
    null,
    Buffer.from(JSON.stringify(fields)),
    pair.privateKey
  ).toString('base64url')
}
const accountId = 'c00001'
const host = { computerId: 'b00001', gatewayId: 'gw-a', generation: 2 }
const writer = { ...host, agentId: 'a2', upstreamAgentId: 'writer' }
const inventory = {
  version: 1 as const,
  accountId,
  computer: host,
  agents: [{ ...host, agentId: 'a1', upstreamAgentId: 'main' }, writer],
  inventoryRevision: 'i1',
}
const identity = { uid: 'user-a', name: 'User', email: '', orgs: [] }
function request(
  action = '',
  body?: string,
  overrides: Record<string, string> = {}
) {
  const params = new URLSearchParams({
    ...writer,
    generation: '2',
    expectedRevision: 'r4',
    grantRevision: 'g1',
    ...overrides,
  })
  const url = new URL(
    'https://console.invalid/api/accounts/' +
      accountId +
      '/customize' +
      action +
      '?' +
      params
  )
  return [
    new Request(
      url,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: url.origin },
            body,
          }
    ),
    { url, identity, dir: null, claws: {} as KVNamespace },
  ] as const
}

function setup() {
  const now = Date.now()
  const report = { observedAt: now, revision: 'r4' }
  const service = {
    enabled: () => true,
    grants: async () => [
      {
        ...host,
        version: 1 as const,
        accountId,
        actorId: 'user-a',
        organisationRole: 'owner' as const,
        capabilities: ['discover', 'agent.open', 'agent.edit'] as (
          'discover' | 'agent.open' | 'agent.edit'
        )[],
        grantRevision: 'g1',
        expiresAt: now + 60000,
      },
    ],
    inventory: async () => [inventory],
    publicIds: new Set(['standard']),
    source: {
      now: Date.now,
      key: async () => key,
      read: async ({ kind, challenge, target: t }) => {
        const body = JSON.stringify(
          kind === 'plugins.list'
            ? {
                plugins: [
                  { installed: false, id: 'catalog' },
                  {
                    installed: true,
                    id: 'shared',
                    enabled: true,
                    origin: 'bundled',
                    runtime: { state: 'active', error: 'private' },
                  },
                ],
              }
            : kind === 'skills.status'
              ? {
                  agentId: writer.upstreamAgentId,
                  skills: [
                    {
                      blockedByAllowlist: false,
                      blockedByAgentFilter: true,
                      modelVisible: true,
                      commandVisible: true,
                      skillKey: 'hidden',
                    },
                    {
                      blockedByAllowlist: false,
                      blockedByAgentFilter: false,
                      modelVisible: true,
                      commandVisible: true,
                      disabled: false,
                      eligible: true,
                      bundled: false,
                      source: 'openclaw-workspace',
                      skillKey: 'writing',
                      filePath: 'private',
                      missing: {
                        bins: [],
                        anyBins: [],
                        env: [],
                        os: [],
                        config: [],
                      },
                    },
                  ],
                }
              : {
                  name: 'Writer',
                  overrides: { model: 'standard', voice: 'private' },
                }
        )
        return {
          ...report,
          body,
          signature: signature([
            'customize.read.v1',
            kind,
            challenge,
            accountId,
            t.computerId,
            t.gatewayId,
            t.generation,
            t.scope,
            ...(t.scope === 'agent' ? [t.agentId, t.upstreamAgentId] : []),
            now,
            report.revision,
            body,
          ]),
        }
      },
    } satisfies SignedSource,
  }
  return service
}

describe('Customize route behind verified server producers', () => {
  it('selects one visible agent and strips native paths, diagnostics and catalog entries', async () => {
    const route = customizeRoute(setup())
    const result = await route(...request())
    expect(result?.status).toBe(200)
    const response = await result?.json()
    expect(JSON.stringify(response)).not.toContain('filePath')
    expect(JSON.stringify(response)).not.toContain('runtime')
    expect(response).toMatchObject({
      plugins: { data: [{ id: 'shared', status: 'loaded' }] },
      skills: { data: [{ id: 'writing', eligible: true }] },
      canPublish: false,
    })
    const mismatched = await route(...request('', undefined, { agentId: 'a1' }))
    expect(mismatched?.status).toBe(404)
  })
  it('rejects replay, altered bodies and a sibling signature independently', async () => {
    const service = setup()
    const route = customizeRoute({
      ...service,
      source: {
        ...service.source,
        read: async (query) => {
          if (query.kind === 'plugins.list')
            return service.source.read({ ...query, challenge: 'old' })
          if (query.kind === 'skills.status')
            return service.source.read({
              ...query,
              target: {
                ...writer,
                scope: 'agent',
                agentId: 'a1',
                upstreamAgentId: 'main',
              },
            })
          return {
            ...(await service.source.read(query)),
            body: JSON.stringify({ name: 'Other' }),
          }
        },
      },
    })
    expect(await (await route(...request()))?.json()).toMatchObject({
      plugins: null,
      skills: null,
      profile: null,
      canDraftName: false,
    })
  })
  it('rejects ambiguous inventory before any connector read', async () => {
    const services = setup()
    let reads = 0
    const route = customizeRoute({
      ...services,
      inventory: async () => [inventory, inventory],
      source: {
        ...services.source,
        read: async () => {
          reads++
          return null
        },
      },
    })
    expect((await route(...request()))?.status).toBe(404)
    expect(reads).toBe(0)
  })
  it('limits imports, reports conflicts and exports public references only', async () => {
    const route = customizeRoute(setup())
    const profile = JSON.stringify({ version: 1, name: 'Editor' })
    expect((await route(...request('/preview', profile)))?.status).toBe(200)
    expect(
      (await route(...request('/preview', profile, { expectedRevision: 'r3' })))
        ?.status
    ).toBe(409)
    expect(
      (await route(...request('/preview', ' '.repeat(16385))))?.status
    ).toBe(400)
    expect(await (await route(...request('/export')))?.json()).toEqual({
      version: 1,
      model: 'standard',
    })
  })
})
it('locks durable drafts until storage and a matching grant are available', async () => {
  const services = setup()
  const args = request('/versions', '"draft"', {
    kind: 'workshop',
    documentId: 'work',
    version: '0',
  })
  expect((await customizeRoute(services)(...args))?.status).toBe(503)
  const route = customizeRoute({
    ...services,
    versions: () => ({
      append: async () => ({ version: 1 }),
      readVersion: async () => null,
    }),
  })
  expect(
    (
      await route(
        ...request('/versions', '"draft"', {
          kind: 'workshop',
          documentId: 'work',
          version: '0',
          grantRevision: 'old',
        })
      )
    )?.status
  ).toBe(409)
  expect(
    await (
      await route(
        ...request('/versions', '"draft"', {
          kind: 'workshop',
          documentId: 'work',
          version: '0',
        })
      )
    )?.json()
  ).toMatchObject({ ok: true, version: 1 })
})
