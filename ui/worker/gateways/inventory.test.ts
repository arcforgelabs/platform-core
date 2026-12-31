import { describe, expect, it } from 'vitest'
import { resolveAgentOpen, visibleAgents } from './inventory'

// Minimal projection of the two siblings and the foreign namesake in
// docs/handover/console-v0/examples.ts at dd722eae (planning branch only).
const now = 1800000000000
const context = { version: 1, accountId: 'c00001' } as const
const computer = { computerId: 'b00001', gatewayId: 'gw-a', generation: 2 }
const main = { ...computer, agentId: 'a1', upstreamAgentId: 'main' }
const writer = { ...computer, agentId: 'a2', upstreamAgentId: 'writer' }
const target = { scope: 'agent', ...writer } as const
const inventory = {
  ...context,
  computer,
  inventoryRevision: 'i1',
  agents: [main, writer],
}
const other = { computerId: 'b00002', gatewayId: 'gw-b', generation: 1 }
const foreign = {
  ...inventory,
  accountId: 'c00002',
  computer: other,
  agents: [{ ...other, agentId: 'a3', upstreamAgentId: 'writer' }],
}
const access = {
  ...context,
  ...computer,
  actorId: 'user-a',
  grantRevision: 'g1',
  capabilities: ['discover', 'agent.open'],
  expiresAt: now + 60000,
}
const read = {
  enabled: true,
  ...context,
  actorId: access.actorId,
  now,
  grants: [access],
  inventory: [foreign, inventory],
}

describe('gateway inventory', () => {
  it('opens each sibling by both IDs and never defaults to the first agent', () => {
    expect(visibleAgents(read)).toEqual([main, writer])
    expect(resolveAgentOpen(read, target)).toEqual({ target })
    const first = { ...main, scope: 'agent' } as const
    expect(resolveAgentOpen(read, first)).toEqual({ target: first })
    expect(
      resolveAgentOpen(read, { ...target, agentId: main.agentId })
    ).toEqual({ code: 'not_found' })
    expect(
      resolveAgentOpen(read, { ...target, upstreamAgentId: 'Writer' })
    ).toEqual({ code: 'not_found' })
    expect(resolveAgentOpen(read, { ...target, generation: 1 })).toEqual({
      code: 'conflict',
    })
  })
  it('excludes foreign rows even with their own grants and scopes namesakes by host', () => {
    const sameAccount = { ...foreign, accountId: read.accountId }
    const both = {
      ...read,
      grants: [
        access,
        { ...access, ...other },
        { ...access, ...other, accountId: foreign.accountId },
      ],
    }
    const namesake = { scope: 'agent', ...foreign.agents[0] } as const
    expect(visibleAgents(both)).toEqual([main, writer])
    expect(resolveAgentOpen(both, namesake)).toEqual({ code: 'not_found' })
    expect(
      resolveAgentOpen(
        { ...both, inventory: [inventory, sameAccount] },
        namesake
      )
    ).toEqual({ target: namesake })
  })
  it('hides rows and deep links on grant loss, actor mismatch, expiry or rebuild', () => {
    for (const grants of [
      [],
      [{ ...access, capabilities: [], grantRevision: 'g2' }],
      [{ ...access, actorId: 'someone-else' }],
      [{ ...access, expiresAt: now }],
      [{ ...access, generation: 1 }],
      [access, access],
    ]) {
      const changed = { ...read, grants }
      expect(visibleAgents(changed)).toEqual([])
      expect(resolveAgentOpen(changed, target)).toEqual({ code: 'not_found' })
    }
    expect(visibleAgents({ ...read, enabled: undefined })).toEqual([])
    expect(
      resolveAgentOpen(
        { ...read, grants: [{ ...access, capabilities: ['discover'] }] },
        target
      )
    ).toEqual({ code: 'denied' })
  })
  it('quarantines duplicate claims and ignores rows from the wrong host', () => {
    for (const duplicate of [
      { ...writer, agentId: 'a4' },
      { ...writer, upstreamAgentId: 'another' },
    ]) {
      const agents = [writer, duplicate, main, foreign.agents[0]]
      const ambiguous = { ...read, inventory: [{ ...inventory, agents }] }
      expect(visibleAgents(ambiguous)).toEqual([main])
      expect(resolveAgentOpen(ambiguous, target)).toEqual({ code: 'not_found' })
    }
    expect(
      visibleAgents({ ...read, inventory: [inventory, inventory] })
    ).toEqual([])
  })
})
