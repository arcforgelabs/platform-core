import { expect, it } from 'vitest'
import { hostBuildOrder, provisioning } from './provisioning'

const host = {
  computerId: '6c708600-eaca-4ab7-a5c8-c9154a657b57',
  gatewayId: 'b7k2mq',
  generation: 2,
}
const agent = { ...host, agentId: 'a', upstreamAgentId: 'writer' }
const existing = { kind: 'existing', host } as const
const dedicated = { kind: 'new', offerId: 'small' } as const
const local = {
  kind: 'local',
  computerId: host.computerId,
  generation: 2,
  offerId: 'team',
} as const
function setup(
  placement: typeof existing | typeof dedicated | typeof local,
  installed = true
) {
  const offer = {
    version: 1,
    accountId: 'org',
    actorId: 'owner',
    requestId: 'request',
    source: { kind: 'template', id: 't', revision: 'v1' },
    placement,
    orderId: 'order',
    quoteRevision: 'q1',
    currency: 'AUD',
    amountMinor: 500,
    validUntil: 1000,
  } as const
  const store = new Map<string, unknown>()
  const calls: string[] = []
  let event = 0
  const policy = {
    allowed: true,
    paid: false,
    reserved: host.gatewayId,
    lost: false,
    online: true,
    wrong: false,
    sibling: false,
    enrolled: true,
  }
  let lostId: string | null = null
  const api = provisioning(true, {
    transaction: async (fn) =>
      fn({
        get: async <T>(key: string) => store.get(key) as T | undefined,
        put: async (k, v) => {
          store.set(k, structuredClone(v))
        },
      }),
    billing: {
      quote: async () => offer,
      accept: async () => offer,
      verified: async () =>
        policy.paid
          ? {
              ...offer,
              paymentState: 'verified',
              eventId: String(++event),
              recordedAt: 999,
            }
          : null,
    },
    allowed: async () => policy.allowed,
    local: installed
      ? {
          allowed: async () => policy.enrolled,
          reserve: async () => policy.reserved,
          dispatch: async (j) => {
            expect(hostBuildOrder(j)).toEqual({
              account_id: offer.accountId,
              box_id: host.gatewayId,
              operation_id: j.operationId,
              computer_id: host.computerId,
              generation: 2,
              offer_id: 'team',
            })
            expect(j.state).toBe('provisioning')
            calls.push('local')
            throw Error('lost acknowledgement')
          },
          inspect: async () =>
            !policy.online
              ? 'pending'
              : policy.sibling
                ? { ...host, gatewayId: 'b7k2mr' }
                : policy.wrong
                  ? { ...host, generation: 3 }
                  : host,
        }
      : undefined,
    dispatch: async (j) => {
      if (policy.lost) {
        lostId = j.operationId
        policy.lost = false
        throw new Error('not sent')
      }
      if (lostId) {
        expect(j.operationId).toBe(lostId)
        lostId = null
      }
      calls.push(j.state)
      if (j.state === 'provisioning') throw new Error('lost acknowledgement')
    },
    inspect: async (job) => {
      expect(job.operationId).toBeTruthy()
      if (lostId) return 'absent'
      return host
    },
    verify: async () => agent,
  })
  return { api, offer, calls, policy, tick: () => api.advance('org', 'order') }
}
it.each([existing, dedicated, local])(
  'reconciles one $kind job before exposing its verified agent',
  async (placement) => {
    const { api, offer, calls, policy, tick } = setup(placement)
    const q = await api.quote(offer)
    await expect(api.accept({ ...q, amountMinor: 1 })).rejects.toThrow(
      'conflict'
    )
    await api.accept(q)
    await expect(tick()).rejects.toThrow('denied')
    policy.paid = true
    const job = await tick()
    if (placement.kind !== 'existing') {
      await expect(tick()).rejects.toThrow('lost acknowledgement')
      expect((await tick()).state).toBe('configuring')
    }
    policy.allowed = false
    await expect(tick()).rejects.toThrow('denied')
    policy.allowed = true
    policy.lost = true
    await expect(tick()).rejects.toThrow('not sent')
    expect((await tick()).target).toBeNull()
    expect((await tick()).state).toBe('verifying')
    const ready = await tick()
    expect(ready).toMatchObject({
      state: 'ready',
      jobId: job.jobId,
      target: agent,
    })
    expect(await tick()).toEqual(ready)
    expect(calls).toEqual(
      placement.kind === 'local'
        ? ['local', 'configuring']
        : placement.kind === 'new'
          ? ['provisioning', 'configuring']
          : ['configuring']
    )
  }
)

it('never substitutes Cloud or another enrollment after a Local order', async () => {
  const disabled = setup(local, false)
  await expect(disabled.api.quote(disabled.offer)).rejects.toThrow('denied')
  const { api, offer, policy, tick, calls } = setup(local)
  const q = await api.quote(offer)
  await expect(
    api.accept({ ...q, placement: { ...local, generation: 3 } })
  ).rejects.toThrow('conflict')
  await api.accept(q)
  policy.paid = true
  await tick()
  await expect(tick()).rejects.toThrow('lost acknowledgement')
  policy.online = false
  expect((await tick()).state).toBe('provisioning')
  policy.online = true
  policy.sibling = true
  await expect(tick()).rejects.toThrow('conflict')
  policy.sibling = false
  policy.wrong = true
  await expect(tick()).rejects.toThrow('conflict')
  policy.enrolled = false
  await expect(tick()).rejects.toThrow('denied')
  expect(calls).toEqual(['local'])
})

it('refuses the existing Arc identity before dispatch', async () => {
  const { api, offer, policy, tick, calls } = setup(local)
  await api.accept(await api.quote(offer))
  policy.paid = true
  policy.reserved = 'b2ka0z'
  await expect(tick()).rejects.toThrow('conflict')
  expect(calls).toEqual([])
})
