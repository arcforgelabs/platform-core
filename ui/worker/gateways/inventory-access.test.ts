import { generateKeyPairSync, sign } from 'node:crypto'
import { expect, it } from 'vitest'
import { identity as fields, type SignedSource } from '../customize/signed'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory } from '../keycloak'
import type { Access } from '../pg/access'
import type { ConnectorChannel } from './connector-transport'
import { inventoryService } from './inventory-access'

it.each(['in-process', 'binding'])(
  '%s serves signed, agent-scoped inventory without opening the wider pilot or a gateway link',
  async (mode) => {
    const accountId = 'c00001'
    const host = { computerId: 'box', gatewayId: 'gw', generation: 2 }
    const grant: Access = {
      ...host,
      accountId,
      actorId: 'viewer',
      version: 1,
      organisationRole: 'member',
      capabilities: ['discover', 'agent.open'],
      grantRevision: 'revision',
      expiresAt: Date.now() + 60000,
    }
    const pair = generateKeyPairSync('ed25519')
    const publicKey = pair.publicKey.export({ format: 'jwk' }).x!
    let enabled = true,
      member = true,
      current = true,
      disconnect = false
    const seen = new Set<string>()
    const rpc = async (
      method: string,
      q: Parameters<SignedSource['read']>[0]
    ) => {
      seen.add(method + ':' + q.kind)
      const agentId =
        q.target.scope === 'agent' ? q.target.upstreamAgentId : undefined
      const body = JSON.stringify(
        q.kind === 'agents.list'
          ? { agents: [{ id: 'main' }, { id: 'writer' }, { id: 'private' }] }
          : q.kind === 'plugins.list'
            ? {
                plugins: [
                  {
                    installed: true,
                    enabled: true,
                    id: 'shared',
                    origin: 'bundled',
                    runtime: { state: 'active', error: 'private' },
                  },
                ],
              }
            : {
                agentId,
                skills: [
                  {
                    skillKey: 'skill-' + agentId,
                    blockedByAllowlist: false,
                    blockedByAgentFilter: false,
                    modelVisible: true,
                    commandVisible: true,
                    eligible: true,
                    bundled: false,
                    disabled: false,
                    filePath: 'private',
                    missing: {
                      bins: [],
                      anyBins: [],
                      os: [],
                      env: [],
                      config: [],
                    },
                  },
                ],
              }
      )
      const observedAt = Date.now()
      if (disconnect && q.kind === 'skills.status') current = false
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
      return { body, observedAt, revision: 'v1', signature }
    }
    const channel: ConnectorChannel = {
      ...grant,
      enrolledKey: publicKey,
      current: () => current,
      request: rpc as unknown as ConnectorChannel['request'],
    }
    const deps = {
      verify: async () => ({
        uid: 'viewer',
        name: 'User',
        email: 'viewer@example.test',
        orgs: [],
      }),
      directory: {
        accountsOf: async () =>
          member ? [{ id: accountId, name: 'Example', role: 'member' }] : [],
      } as unknown as AccountsDirectory,
      inventory: {
        enabled: (id: string) => id === accountId,
        customizeEnabled: () => enabled,
        access: { visible: async () => [grant] },
        registry: async () =>
          ['main', 'writer'].map((id) => ({
            inventory_revision: 'r',
            agent_id: 'stable-' + id,
            upstream_agent_id: id,
            node_id: null,
          })),
        keys: async () => [
          {
            ...host,
            accountId,
            publicKey,
            revision: 'pin',
            expiresAt: grant.expiresAt,
          },
        ],
        channel: async () => channel,
      },
    }
    const env = {
      CONSOLE_ORIGIN: 'https://console.example',
      CLAWS: { get: async () => null },
    } as unknown as Env
    const { inventory, ...auth } = deps
    if (mode === 'binding')
      env.ARC_FORGE_INVENTORY = inventoryService(inventory, {
        dir: auth.directory,
        claws: env.CLAWS,
      })
    const get = (path: string) =>
      handleApi(
        new Request(env.CONSOLE_ORIGIN + path),
        env,
        mode === 'binding' ? auth : deps
      )
    const base = '/api/accounts/' + accountId
    const list = base + '/agents?view=customize'
    const select =
      base +
      '/customize?computerId=box&gatewayId=gw&generation=2&agentId=stable-writer&upstreamAgentId=writer'
    const me = await (await get('/api/me')).json()
    expect(me).toMatchObject({ inventoryAccount: accountId })
    expect(me).not.toHaveProperty('pilotAccount')
    for (const path of [
      base + '/agents',
      base + '/customize/export',
      list.replace(accountId, 'c00002'),
    ])
      expect((await get(path)).status, path).toBe(404)
    if (mode === 'binding') {
      const binding = env.ARC_FORGE_INVENTORY
      env.ARC_FORGE_INVENTORY = {
        async admitted() {
          throw Error('unavailable')
        },
        async inspect() {
          return null
        },
      }
      expect(await (await get('/api/me')).json()).not.toHaveProperty(
        'inventoryAccount'
      )
      expect((await get(list)).status).toBe(404)
      env.ARC_FORGE_INVENTORY = binding
    }
    enabled = false
    expect((await get(list)).status).toBe(404)
    enabled = true
    member = false
    expect((await get(select)).status).toBe(404)
    member = true
    expect(seen.size).toBe(0)
    const picker = await (await get(list)).json()
    expect(picker).toMatchObject({
      customize: true,
      agents: [
        { agentId: 'stable-main', canOpen: false, canInspect: true },
        { agentId: 'stable-writer', canOpen: false, canInspect: true },
      ],
    })
    expect(JSON.stringify(picker)).not.toContain('private')
    const view = await (await get(select)).json()
    expect(view).toMatchObject({
      profile: null,
      canDraftName: false,
      plugins: { data: [{ id: 'shared' }] },
      skills: { data: [{ id: 'skill-writer' }] },
    })
    expect(JSON.stringify(view)).not.toContain('private')
    expect(seen).toEqual(
      new Set(
        ['agents.list', 'plugins.list', 'skills.status'].map(
          (k) => 'arcforge.inventory.read:' + k
        )
      )
    )
    expect(
      (await get(select.replace('stable-writer', 'stable-main'))).status
    ).toBe(404)
    grant.capabilities = ['discover']
    expect((await get(select)).status).toBe(404)
    expect(await (await get(list)).json()).toMatchObject({
      agents: [{ canInspect: false }, { canInspect: false }],
    })
    grant.capabilities = ['discover', 'agent.open']
    disconnect = true
    expect((await get(select)).status).toBe(404)
  }
)
