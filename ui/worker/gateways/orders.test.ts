import { expect, it, vi } from 'vitest'
import { sandboxBilling } from '../billing/orders'
import { connectHost } from './host-delivery'
import { provisioning } from './provisioning'

it('recovers an accepted shared-host order after a lost Billing response without resubmitting', async () => {
  const rows = new Map<string, unknown>()
  const transaction: Parameters<
    typeof sandboxBilling
  >[2]['transaction'] = async (fn) =>
    fn({
      get: async <T>(k: string) => rows.get(k) as T | undefined,
      put: async (k, v) => {
        rows.set(k, structuredClone(v))
      },
    })
  const accountId = 'c00001',
    actorId = 'owner'
  const host = { computerId: 'computer', gatewayId: 'gateway', generation: 2 }
  let entitled = false
  const billing = sandboxBilling(accountId, 'test:c00001:cus_a', {
    transaction,
    authorized: async () => true,
    webhookSecret: crypto.randomUUID(),
    price: async () => ({
      priceId: 'shared',
      currency: 'AUD',
      amountMinor: 0,
      recurringMinor: 0,
      usageTerms: 'Shared host',
      validUntil: Date.now() + 60000,
    }),
    entitled: async () => entitled,
    settledInvoice: async () => null,
  })
  let calls = 0
  const jobs = provisioning(true, {
    transaction,
    billing: {
      ...billing,
      accept: async (...args) => {
        calls++
        await billing.accept(...args)
        throw new Error('lost response')
      },
    },
    allowed: async () => true,
    dispatch: async () => {},
    inspect: async () => host,
    verify: async () => null,
  })
  await expect(
    billing.quote({
      accountId,
      actorId,
      version: 1,
      requestId: 'local',
      source: { kind: 'template', id: 'template', revision: 'r1' },
      placement: {
        kind: 'local',
        computerId: '6c708600-eaca-4ab7-a5c8-c9154a657b57',
        generation: 1,
        offerId: 'team',
      },
    })
  ).rejects.toThrow('denied')
  const quote = await jobs.quote({
    accountId,
    actorId,
    version: 1,
    requestId: 'req',
    source: { kind: 'template', id: 'template', revision: 'r1' },
    placement: { kind: 'existing', host },
  })
  const status = (actor: string) =>
    jobs.status(accountId, actor, quote.orderId, quote.quoteRevision)
  await expect(jobs.accept(quote)).rejects.toThrow('lost response')
  expect((await status(actorId)).state).toBe('unknown')
  await expect(status('other')).rejects.toThrow('not_found')
  await expect(jobs.advance(accountId, quote.orderId)).rejects.toThrow('denied')
  entitled = true
  const job = await jobs.advance(accountId, quote.orderId)
  expect(job.state).toBe('configuring')
  expect((await status(actorId)).job).toMatchObject({
    jobId: job.jobId,
    state: 'configuring',
  })
  expect(calls).toBe(1)
})

it('reconciles two Host orders on one computer through Billing and Gateways', async () => {
  let beforeCommit: (() => Promise<void>) | undefined
  const rows = new Map<string, unknown>()
  const transaction: Parameters<
    typeof sandboxBilling
  >[2]['transaction'] = async (fn) =>
    fn({
      get: async <T>(key: string) => rows.get(key) as T | undefined,
      put: async (k, v) => {
        if (beforeCommit) {
          const prior = rows.get(k)
          const pause = beforeCommit
          beforeCommit = undefined
          await pause()
          if (rows.get(k) !== prior) throw Error('write conflict')
        }
        rows.set(k, structuredClone(v))
      },
    })
  const user = { accountId: 'c00001', actorId: 'owner' }
  const computer = {
    computerId: crypto.randomUUID(),
    generation: 1,
    offerId: 'team',
  }
  const source = { kind: 'template', id: 'default', revision: '1' } as const
  let enrolled = true
  let owner = true
  let wait: Promise<void> | undefined
  const billing = sandboxBilling(user.accountId, 'test:c00001:cus_a', {
    transaction,
    authorized: async () => enrolled,
    canReadHostReceipt: async () => {
      await wait
      return owner
    },
    webhookSecret: crypto.randomUUID(),
    price: async () => {
      throw Error('VPS charge')
    },
    localTerms: async () => ({
      priceId: 'host',
      amountMinor: 0,
      recurringMinor: 0,
      currency: 'AUD',
      usageTerms: 'Local compute',
      validUntil: Date.now() + 60000,
    }),
    entitled: async () => true,
    settledInvoice: async () => null,
  })
  let lost = true
  let active = true
  const connect = () =>
    connectHost({
      transaction,
      current: async (_tx, j) =>
        active && enrolled && owner && j.quote.actorId === user.actorId,
      billing: {
        ...billing,
        accept: async (...args) => {
          const q = await billing.accept(...args)
          if (lost) throw Error('lost')
          return q
        },
      },
      allowed: async () => true,
      local: {
        allowed: async (r) =>
          r.placement.kind === 'local' &&
          r.placement.draft?.grantRevision === '1',
        reserve: async (j) => {
          const p = j.quote.placement
          if (p.kind !== 'local') throw Error('wrong placement')
          return p.draft?.name === 'Scout'
            ? 'b00001'
            : p.draft?.name === 'Sage'
              ? 'b00002'
              : 'b00003'
        },
      },
      dispatch: async () => {},
      inspect: async (j) => j.host!,
      verify: async (j) => ({
        ...j.host!,
        agentId: j.jobId,
        upstreamAgentId: 'default',
      }),
      directory: async () => ({
        computers: [{ ...computer, label: 'PC' }],
        source,
        grantRevision: '1',
      }),
    })
  const delivery = connect()
  const service = delivery.orders
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    const request = () => ({
      source,
      placement: { ...computer, kind: 'local' as const },
      requestId: crypto.randomUUID(),
      grantRevision: '1',
      name: 'Scout',
    })
    const stalled = await service.quote(user, request())
    let resume!: () => void
    const paused = new Promise<void>((start) => {
      beforeCommit = () =>
        new Promise<void>((resolve) => {
          resume = resolve
          start()
        })
    })
    const committing = billing.accept(
      stalled.orderId,
      user.actorId,
      stalled.quoteRevision
    )
    await paused
    clock.mockReturnValue(62000)
    expect(
      await billing.acceptance(
        stalled.orderId,
        user.actorId,
        stalled.quoteRevision
      )
    ).toBe('expired-unaccepted')
    resume()
    await expect(committing).rejects.toThrow('write conflict')
    clock.mockReturnValue(1000)
    await expect(
      billing.accept(stalled.orderId, user.actorId, stalled.quoteRevision)
    ).rejects.toThrow('expired')
    const revoked = await service.quote(user, request())
    enrolled = false
    await expect(
      service.accept(user, revoked.orderId, revoked.quoteRevision)
    ).rejects.toThrow('denied')
    clock.mockReturnValue(62000)
    owner = false
    await expect(
      service.status(user, revoked.orderId, revoked.quoteRevision)
    ).rejects.toThrow('denied')
    owner = true
    expect(
      await service.status(user, revoked.orderId, revoked.quoteRevision)
    ).toBe('expired-unaccepted')
    expect((await service.load(user)).pending).toBeNull()
    enrolled = true
    const race = await service.quote(user, request())
    let release!: () => void
    wait = new Promise<void>((resolve) => {
      release = resolve
    })
    const read = billing.acceptance(
      race.orderId,
      user.actorId,
      race.quoteRevision
    )
    await expect(
      service.accept(user, race.orderId, race.quoteRevision)
    ).rejects.toThrow('lost')
    enrolled = false
    clock.mockReturnValue(130000)
    release()
    expect(await read).toBe('accepted')
    expect((await service.load(user)).pending?.name).toBe('Scout')
    expect(await service.status(user, race.orderId, race.quoteRevision)).toBe(
      'accepted'
    )
    await expect(
      delivery.advance(user.accountId, race.orderId)
    ).rejects.toThrow('denied')
    await service.acknowledge(user, race.orderId, race.quoteRevision)
    enrolled = true
  } finally {
    clock.mockRestore()
  }
  const ids = []
  for (const name of ['Scout', 'Sage']) {
    const input = {
      source,
      name,
      requestId: crypto.randomUUID(),
      placement: { ...computer, kind: 'local' as const },
      grantRevision: '1',
    }
    const q = await service.quote(user, input)
    await expect(
      service.quote(user, { ...input, name: 'Changed' })
    ).rejects.toThrow('conflict')
    const accept = service.accept(user, q.orderId, q.quoteRevision)
    if (lost) {
      await expect(accept).rejects.toThrow('lost')
      expect((await service.load(user)).pending?.name).toBe(name)
      await expect(
        service.status(
          { ...user, actorId: 'other' },
          q.orderId,
          q.quoteRevision
        )
      ).rejects.toThrow('not_found')
      expect(await service.status(user, q.orderId, q.quoteRevision)).toBe(
        'accepted'
      )
      lost = false
    } else expect(await accept).toBe('accepted')
    expect((await service.load(user)).pending?.name).toBe(name)
    await service.acknowledge(user, q.orderId, q.quoteRevision)
    expect((await service.load(user)).pending).toBeNull()
    const tick = () => delivery.advance(user.accountId, q.orderId)
    await tick()
    const claimed = await tick()
    const extra =
      name === 'Sage'
        ? await service.quote(user, {
            ...input,
            name: 'No space',
            requestId: crypto.randomUUID(),
          })
        : null
    if (extra) {
      await service.accept(user, extra.orderId, extra.quoteRevision)
      await service.acknowledge(user, extra.orderId, extra.quoteRevision)
      await delivery.advance(user.accountId, extra.orderId)
      await delivery.advance(user.accountId, extra.orderId)
    }
    const device = {
      account_id: user.accountId,
      computer_id: computer.computerId,
      generation: computer.generation,
    }
    expect(await delivery.device.poll({ ...device, generation: 2 })).toBeNull()
    owner = false
    expect(await delivery.device.poll(device)).toBeNull()
    owner = true
    const order = await delivery.device.poll(device)
    if (!order) throw Error('missing order')
    expect(order.box_id).toBe(name === 'Scout' ? 'b00001' : 'b00002')
    const restarted = connect()
    expect(await restarted.device.poll(device)).toEqual(order)
    expect(await tick()).toEqual(claimed)
    active = false
    await expect(restarted.device.staged(device, order)).rejects.toThrow(
      'denied'
    )
    active = true
    await expect(
      restarted.device.staged(device, { ...order, box_id: 'b00003' })
    ).rejects.toThrow('conflict')
    await restarted.device.staged(device, order)
    await restarted.device.staged(device, order)
    if (extra) {
      const sibling = await restarted.device.poll(device)
      if (sibling?.box_id !== 'b00003') throw Error('missing sibling')
      await restarted.device.staged(device, sibling)
      await restarted.allocator.complete(sibling, 'failed')
      expect(
        (await restarted.advance(user.accountId, extra.orderId)).state
      ).toBe('failed')
      await connect().device.staged(device, sibling)
      await expect(
        connect().allocator.complete(sibling, 'allocated')
      ).rejects.toThrow('conflict')
    }
    expect(await restarted.device.poll(device)).toBeNull()
    expect((await tick()).state).toBe('provisioning')
    enrolled = false
    await expect(restarted.allocator.authorize(order)).rejects.toThrow('denied')
    enrolled = true
    expect(await restarted.allocator.authorize(order)).toEqual(order)
    await restarted.allocator.complete(order, 'allocated')
    for (let n = 0; n < 3; n++) await tick()
    ids.push((await tick()).target?.gatewayId)
    await connect().device.staged(device, order)
    await expect(
      connect().device.staged(device, { ...order, offer_id: 'team-max' })
    ).rejects.toThrow('conflict')
    expect((await tick()).state).toBe('ready')
  }
  expect(ids).toEqual(['b00001', 'b00002'])
})
