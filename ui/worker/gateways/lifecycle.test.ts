import { expect, it } from 'vitest'
import { lifecycle } from './lifecycle'

it('reconciles a lost resize before a separate same-owner cancellation', async () => {
  const store = new Map<string, unknown>()
  const calls: string[] = []
  let confirmed = false,
    owner = true
  const { reconcile, recover } = lifecycle(true, {
    transaction: async (fn) =>
      fn({
        get: async <T>(key: string) => store.get(key) as T | undefined,
        put: async (k, v) => {
          store.set(k, structuredClone(v))
        },
      }),
    owns: async (r) => owner && r.actorId === 'owner' && r.orderId === 'paid',
    allowed: async () => true,
    inspect: async (op) =>
      calls.includes(op.operationId)
        ? confirmed
          ? 'confirmed'
          : 'pending'
        : 'absent',
    sealAbsent: async () => false,
    submit: async (op) => {
      calls.push(op.operationId)
      if (op.request.kind === 'resize') throw new Error('lost acknowledgement')
    },
  })
  const host = {
    accountId: 'account',
    computerId: 'computer',
    gatewayId: 'gw',
    generation: 2,
    actorId: 'owner',
    orderId: 'paid',
  }
  const resize = {
    ...host,
    requestId: 'r1',
    kind: 'resize',
    sku: 'large',
    quoteRevision: 'q',
  } as const
  const cancel = { ...host, requestId: 'r2', kind: 'cancel' } as const
  await expect(reconcile(resize)).rejects.toThrow('lost acknowledgement')
  expect(await reconcile(resize)).toBe('pending')
  await expect(reconcile({ ...resize, sku: 'other' })).rejects.toThrow(
    'conflict'
  )
  await expect(reconcile(cancel)).rejects.toThrow('conflict')
  expect(calls).toHaveLength(1)
  confirmed = true
  owner = false
  await recover(host.accountId, host.actorId, resize.requestId)
  await expect(reconcile(resize)).rejects.toThrow('not_found')
  await expect(reconcile(cancel)).rejects.toThrow('not_found')
  owner = true
  expect(await reconcile(resize)).toBe('confirmed')
  expect(await reconcile(cancel)).toBe('pending')
  expect(await reconcile(cancel)).toBe('confirmed')
  expect(calls).toHaveLength(2)
})
