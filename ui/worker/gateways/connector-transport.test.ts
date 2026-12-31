import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { identity, type SignedSource } from '../customize/signed'
import type { Access } from '../pg/access'
import {
  connectorTransport,
  enrollmentStore,
  type ConnectorChannel,
} from './connector-transport'
import { gatewayRecords } from './storage'

it('pins an independent generation key, routes only current RPCs and fences old enrollment revisions', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8'))
    const accountId = 'acct'
    const tx = gatewayRecords(accountId, {
      read: async (sql, args) =>
        db.prepare(sql).get(...args) as { payload: string } | null,
      write: async (sql, args) => {
        db.prepare(sql).run(...args)
      },
    })
    const store = enrollmentStore(accountId, async (fn) => fn(tx))
    const pair = generateKeyPairSync('ed25519')
    const publicKey = pair.publicKey.export({ format: 'jwk' }).x!
    const host = {
      accountId,
      computerId: 'box',
      gatewayId: 'gw',
      generation: 2,
    }
    const pin = { ...host, publicKey, expiresAt: Date.now() + 60000 }
    const grant: Access = {
      ...host,
      version: 1,
      actorId: 'u',
      grantRevision: 'g',
      organisationRole: 'member',
      capabilities: ['discover', 'agent.open', 'agent.edit'],
      expiresAt: pin.expiresAt,
    }
    const signal = new AbortController().signal
    const current = () => {}
    let tamper = true
    let duringRead: (() => Promise<unknown>) | undefined
    const rpc = vi.fn(
      async (method: string, q: Parameters<SignedSource['read']>[0]) => {
        if (method === 'arcforge.inventory.rename') return null
        await duringRead?.()
        const observedAt = Date.now(),
          body = '{"agents":[{"id":"writer"}]}'
        return {
          observedAt,
          revision: 'r',
          body,
          signature: sign(
            null,
            Buffer.from(
              JSON.stringify([
                'customize.read.v1',
                q.kind,
                tamper ? 'wrong' : q.challenge,
                ...identity(q),
                observedAt,
                'r',
                body,
              ])
            ),
            pair.privateKey
          ).toString('base64url'),
        }
      }
    )
    const channel: ConnectorChannel = {
      ...grant,
      enrolledKey: publicKey,
      current: () => true,
      request: rpc as unknown as ConnectorChannel['request'],
    }
    await expect(
      store.enroll(pin, null, channel, signal, current)
    ).rejects.toThrow('unverified')
    expect(await store.keys(grant)).toEqual([])
    tamper = false
    const revision = await store.enroll(pin, null, channel, signal, current)
    expect(await store.keys(grant)).toEqual([{ ...pin, revision }])
    await expect(
      store.enroll(pin, null, channel, signal, current)
    ).rejects.toThrow('conflict')
    let writes = false
    const transport = connectorTransport({
      keys: store.keys,
      enabled: () => true,
      writesEnabled: () => writes,
      channel: async () => channel,
    })
    const q = {
      version: 1,
      kind: 'agents.list',
      accountId,
      target: { ...host, scope: 'gateway' },
      challenge: 'fresh',
    } as const
    expect(await transport.read(grant, q, signal)).toBeTruthy()
    const op = {
      name: 'New',
      change: {
        ...grant,
        version: 1 as const,
        target: {
          ...host,
          scope: 'agent' as const,
          agentId: 'a',
          upstreamAgentId: 'writer',
        },
        operationId: 'op',
        healthRevision: 'h',
        expectedRevision: 'r',
      },
    }
    rpc.mockClear()
    await transport.dispatch(grant, op, signal)
    expect(rpc).not.toHaveBeenCalled()
    writes = true
    channel.actorId = 'foreign'
    expect(await transport.read(grant, q, signal)).toBeNull()
    channel.actorId = grant.actorId
    channel.enrolledKey = 'other'
    await transport.dispatch(grant, op, signal)
    expect(rpc).not.toHaveBeenCalled()
    channel.enrolledKey = publicKey
    await transport.dispatch(grant, op, signal)
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      'arcforge.inventory.rename',
      { operationId: 'op', enrollmentRevision: revision },
      signal
    )
    duringRead = () => store.revoke(host, revision, current)
    expect(await transport.read(grant, q, signal)).toBeNull()
    duringRead = undefined
    expect(await store.keys(grant)).toEqual([])
    await expect(
      store.enroll(pin, revision, channel, signal, current)
    ).rejects.toThrow('conflict')
    expect(await transport.read(grant, q, signal)).toBeNull()
  } finally {
    db.close()
  }
})
