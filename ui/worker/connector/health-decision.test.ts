import { describe, expect, it } from 'vitest'
import { decideConnectorHealth } from './health-decision'

// Console V0 revision 1, dd722eae. Only the Signals cases belong here.
const now = 1800000000000
const org = { version: 1, accountId: 'c00001' } as const
const host = { computerId: 'b00001', gatewayId: 'gw-a', generation: 2 }
const writer = {
  ...host,
  scope: 'agent',
  agentId: 'a2',
  upstreamAgentId: 'writer',
} as const
const gateway = { ...host, scope: 'gateway' } as const
const access = {
  ...org,
  ...host,
  capabilities: ['discover', 'agent.open', 'agent.edit', 'desktop.view'],
  expiresAt: now + 60000,
}
const input = { ...org, enabled: true, now, target: writer, access }
const healthy = {
  ...org,
  target: writer,
  source: 'connector',
  sequence: 21,
  observedAt: now - 1000,
  expiresAt: now + 179000,
  state: 'connected',
  healthRevision: 'h1',
  allowedActions: ['agent.edit'],
  reason: 'fresh_report',
  incidentId: null,
} as const
const stale = {
  ...healthy,
  observedAt: now - 180000,
  expiresAt: now,
  state: 'stale',
  healthRevision: 'h2',
  allowedActions: [],
  incidentId: 'incident-1',
  reason: 'report_expired',
} as const
const previousGeneration = {
  ...healthy,
  target: { ...writer, generation: 1 },
  sequence: 55,
}

describe('connector edit health', () => {
  it('limits fresh actions and their lifetime to current access and the exact target', () => {
    const evidence = [healthy, previousGeneration]
    expect(decideConnectorHealth({ ...input, evidence })).toMatchObject({
      state: 'connected',
      reason: 'fresh_report',
      healthRevision: 'h1',
      sequence: 21,
      expiresAt: now + 60000,
      allowedActions: ['agent.edit'],
    })
    for (const grant of [
      { ...access, capabilities: ['discover'] },
      { ...access, expiresAt: now },
      { ...access, capabilities: [] },
    ]) {
      expect(
        decideConnectorHealth({ ...input, access: grant, evidence })
          .allowedActions
      ).toEqual([])
    }
    expect(
      decideConnectorHealth({ ...input, enabled: false, evidence })
        .allowedActions
    ).toEqual([])
  })

  it('requires both a whole-host grant and a gateway report for shared changes', () => {
    const shared = { ...input, target: gateway }
    const admin = { ...access, capabilities: ['discover', 'gateway.edit'] }
    const evidence = [
      { ...healthy, target: gateway, allowedActions: ['gateway.edit'] },
    ]
    expect(
      decideConnectorHealth({ ...shared, evidence }).allowedActions
    ).toEqual([])
    expect(
      decideConnectorHealth({ ...shared, access: admin, evidence: [healthy] })
        .allowedActions
    ).toEqual([])
    expect(
      decideConnectorHealth({ ...shared, access: admin, evidence })
        .allowedActions
    ).toEqual(['gateway.edit'])
  })

  it('does not infer removal or readiness from missing, foreign or superseded reports', () => {
    for (const evidence of [
      [],
      [previousGeneration],
      [{ ...healthy, accountId: 'c00002' }],
      [{ ...healthy, target: { ...writer, agentId: 'a1' } }],
      [{ ...healthy, target: { ...writer, upstreamAgentId: 'main' } }],
      [{ ...healthy, state: 'missing' as const }],
    ]) {
      expect(decideConnectorHealth({ ...input, evidence })).toMatchObject({
        state: 'unknown',
        allowedActions: [],
      })
    }
  })

  it('expires at three minutes even if a replay advertises a later deadline', () => {
    expect(
      decideConnectorHealth({ ...input, evidence: [stale] })
    ).toMatchObject({
      state: 'stale',
      reason: 'report_expired',
      incidentId: 'incident-1',
      expiresAt: now,
      allowedActions: [],
    })
    const old = { ...healthy, observedAt: now - 180000 }
    expect(
      decideConnectorHealth({
        ...input,
        evidence: [old, healthy, { ...healthy, sequence: 20 }],
      })
    ).toMatchObject({
      state: 'stale',
      expiresAt: now,
      allowedActions: [],
    })
  })

  it('keeps a shared probe failure separate from an agent update and requires fresh recovery', () => {
    const probe = {
      ...healthy,
      target: gateway,
      source: 'probe',
      sequence: 1,
      state: 'offline',
      incidentId: 'incident-2',
      reason: 'private detail',
    } as const
    const updating = {
      ...healthy,
      source: 'maintenance',
      state: 'updating',
      sequence: 1,
    } as const
    const recovered = {
      ...probe,
      state: 'connected',
      sequence: 2,
      expiresAt: now + 5000,
      incidentId: null,
    } as const
    const sibling = { ...writer, agentId: 'a1', upstreamAgentId: 'main' }
    const reports = [healthy, { ...healthy, target: sibling }, updating, probe]
    for (const target of [writer, sibling]) {
      expect(
        decideConnectorHealth({ ...input, target, evidence: reports })
      ).toMatchObject({
        state: 'offline',
        reason: 'target_offline',
        incidentId: 'incident-2',
        allowedActions: [],
      })
    }
    const evidence = [recovered, ...reports]
    expect(decideConnectorHealth({ ...input, evidence })).toMatchObject({
      state: 'updating',
      allowedActions: [],
    })
    expect(
      decideConnectorHealth({ ...input, target: sibling, evidence })
    ).toMatchObject({
      allowedActions: ['agent.edit'],
      expiresAt: now + 5000,
    })
    expect(
      decideConnectorHealth({
        ...input,
        target: sibling,
        evidence,
        now: now + 5000,
      })
    ).toMatchObject({
      state: 'unknown',
      reason: 'evidence_expired',
      allowedActions: [],
    })
  })
})
