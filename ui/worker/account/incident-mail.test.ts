import { expect, it, vi } from 'vitest'
import { pgDatabase } from '../db'
import { testPools } from '../pg/test-pool'
import { recordSignal } from '../signals/store'
import { incidentMail } from './incident-mail'
import { noticeJobs, reviewNotices } from './notice-jobs'
import { savePreference } from './notice-store'
import type { Scope } from './scope'

it('rechecks the active occurrence and grant before delivering redacted mail once', async () => {
  const pools = await testPools()
  try {
    const db = pgDatabase(pools.system, { role: 'system' })
    const now = Date.now()
    const base = { accountId: 'c00001', version: 1 } as const
    const recipientId = 'member-one'
    const computer = {
      computerId: 'b00001',
      gatewayId: 'gateway-one',
      generation: 1,
    }
    const scope: Scope = {
      access: {
        ...base,
        ...computer,
        actorId: recipientId,
        capabilities: ['discover'],
        organisationRole: 'member',
        grantRevision: 'g1',
        expiresAt: now + 60000,
      },
      inventory: {
        ...base,
        computer,
        inventoryRevision: 'i1',
        observedAt: now,
        agents: [],
        pairedNodeIds: [],
      },
    }
    const send = vi.fn(async () => 'sent' as const)
    let grants = [scope]
    const lane = incidentMail({
      db,
      account: base.accountId,
      enabled: true,
      directory: { roleOf: async () => 'member' },
      destination: async () => ({
        email: 'recipient@example.test',
        verified: true,
        bounced: false,
      }),
      send,
      scopes: async () => grants,
    })
    const publish = () => lane.publish(recipientId, computer.computerId)
    const change = async (sequence: number, state: 'offline' | 'connected') =>
      expect(
        await recordSignal(
          db,
          {
            ...base,
            target: { ...computer, scope: 'gateway' },
            source: 'probe',
            observedAt: now - 100 + sequence,
            sequence,
            expiresAt: now + 60000,
            state,
            allowedActions: [],
            reason: 'fixture',
            healthRevision: String(sequence),
            incidentId: null,
          },
          now
        )
      ).toBe(true)
    await change(1, 'offline')
    expect(await publish()).toBe(0)
    await savePreference(db, {
      ...base,
      recipientId,
      category: 'incident',
      channel: 'email',
      enabled: true,
      preferenceRevision: 'new',
    })
    expect(await publish()).toBe(1)
    await change(2, 'connected')
    await lane.drain()
    await change(3, 'offline')
    await publish()
    grants = []
    await lane.drain()
    expect(send).not.toHaveBeenCalled()
    grants = [scope]
    await change(4, 'connected')
    await change(5, 'offline')
    await publish()
    await publish()
    await lane.drain()
    await publish()
    await lane.drain()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({
      key: expect.any(String),
      category: 'incident',
      email: 'recipient@example.test',
    })
    await savePreference(db, {
      ...base,
      recipientId,
      category: 'backup.failed',
      channel: 'email',
      enabled: true,
      preferenceRevision: 'new',
    })
    const ambiguous = vi.fn(async () => 'uncertain' as const)
    const worker = noticeJobs(db, base.accountId, {
      enabled: true,
      directory: { roleOf: async () => 'member' },
      audience: async () => ({ scope }),
      destination: async () => ({
        email: 'recipient@example.test',
        verified: true,
        bounced: false,
      }),
      send: ambiguous,
    })
    const failure = {
      ...base,
      recipientId,
      category: 'backup.failed',
      eventId: 'backup-failure',
      target: { ...computer, scope: 'gateway' },
    } as const
    await worker.publish(failure)
    await worker.drain()
    await worker.publish(failure)
    expect(await worker.drain()).toBe(0)
    expect(ambiguous).toHaveBeenCalledTimes(1)
    expect(await reviewNotices(db, base.accountId)).toEqual([
      {
        key: expect.any(String),
        category: 'backup.failed',
        state: 'uncertain',
        updatedAt: expect.any(Number),
      },
    ])
    expect(await reviewNotices(db, 'c00002')).toEqual([])
  } finally {
    await pools.pg.close()
  }
}, 60000)
