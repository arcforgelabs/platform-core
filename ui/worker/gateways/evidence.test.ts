import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import type { ConsoleDb } from '../db'
import type { Access } from '../pg/access'
import { gatewayEvidence, gatewayRegistry } from './evidence'

it('binds registry, discovery and route to the same live generation', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8'))
    db.exec(`INSERT INTO gateway_hosts VALUES ('a','c','g',2,'r',1),('b','c','g',2,'r',1),('a','c','g',1,'r',1);
    INSERT INTO gateway_agents VALUES ('a','c','g',2,'one','writer'),('b','c','g',2,'foreign','writer'),('a','c','g',1,'old','writer');
    INSERT INTO gateway_machines VALUES ('a','c','g',2,'m','n');`)
    const reader = {
      prepare: (sql: string) => ({
        bind: (...args: (string | number)[]) => ({
          all: async () => ({ results: db.prepare(sql).all(...args) }),
        }),
      }),
    } as unknown as ConsoleDb
    const host = {
      accountId: 'a',
      computerId: 'c',
      gatewayId: 'g',
      generation: 2,
    }
    const grant: Access = {
      ...host,
      version: 1,
      actorId: 'u',
      organisationRole: 'member',
      grantRevision: 'rev',
      expiresAt: Date.now() + 60000,
      capabilities: ['discover', 'agent.open'],
    }
    const route = {
      ...host,
      inventoryRevision: 'r',
      observedAt: Date.now(),
      expiresAt: grant.expiresAt,
      origin: 'https://gateway.example',
      exactAgentLinks: true,
    }
    let routes = [route]
    let change = false,
      outage = false
    const load = gatewayEvidence(gatewayRegistry(reader), {
      async list() {
        if (change)
          db.exec(
            "UPDATE gateway_agents SET agent_id='new' WHERE agent_id='one'"
          )
        return {
          ...host,
          observedAt: Date.now(),
          value: { agents: [{ id: 'writer' }] },
        }
      },
      async pairings() {
        return {
          ...host,
          observedAt: Date.now(),
          value: [{ ...host, nodeId: 'n' }],
        }
      },
      async verifiedRoutes() {
        if (outage) throw new Error('registry unavailable')
        return routes
      },
    })
    const result = await load(grant)
    expect(result?.inventory.agents.map((a) => a.agentId)).toEqual(['one'])
    expect(result?.inventory.pairedNodeIds).toEqual(['n'])
    expect(result?.origin).toBe(route.origin)
    expect(result).not.toHaveProperty('review')
    for (routes of [
      [],
      [route, route],
      ...[
        { accountId: 'b' },
        { generation: 1 },
        { inventoryRevision: 'old' },
        { exactAgentLinks: false },
        { expiresAt: 0 },
        { origin: 'https://gateway.example/path' },
      ].map((p) => [{ ...route, ...p }]),
    ]) {
      expect((await load(grant))?.origin).toBeNull()
    }
    routes = [route]
    expect(
      (await load({ ...grant, capabilities: ['discover'] }))?.origin
    ).toBeNull()
    outage = true
    const duringOutage = await load(grant)
    expect(duringOutage?.origin).toBeNull()
    expect(duringOutage?.inventory.agents).toEqual(result?.inventory.agents)
    outage = false
    change = true
    expect(await load(grant)).toBeNull()
  } finally {
    db.close()
  }
})
