import { expect, it, vi } from 'vitest'
import worker, { privatePurchase } from './hosted-credits'
import { rehearse } from './hosted-lifecycle'

it('rejects other origins, unsigned calls, live keys, shared bindings and expired runs', async () => {
  const start = Date.now()
  const run = 'a'.repeat(24)
  const origin = 'https://credit-test-' + run + '.example'
  const endpoint = origin + '/stripe/credits/sandbox'
  const s = { run, origin, start, expires: start + 3600000 }
  const env = {
    CHECKOUT_DB: {} as D1Database,
    TEST_SETTINGS: JSON.stringify(s),
    TEST_STRIPE: 'rk_test_fake',
    TEST_SIGNATURE: 'whsec_fake',
    TEST_METRONOME: 'fake',
  }
  const post = (e = env, url = endpoint) =>
    worker.fetch(new Request(url, { method: 'POST' }), e)
  expect((await post()).status).toBe(400)
  expect((await post(env, origin + '/start')).status).toBe(404)
  expect((await post(env, endpoint + '?debug=true')).status).toBe(404)
  expect(
    (await post(env, 'https://other.example/stripe/credits/sandbox')).status
  ).toBe(404)
  expect((await post({ ...env, TEST_STRIPE: 'sk_live_fake' })).status).toBe(404)
  const shared = { ...env, EXTRA_DB: {} }
  expect((await post(shared)).status).toBe(404)
  expect(() => privatePurchase(env, '4.99')).toThrow()
  const purchase = privatePurchase(env, '50')
  expect(purchase.quote).toEqual({
    amount: 5000,
    fee: 750,
    subtotal: 5750,
    bonus: 0,
    credits: 5000,
  })
  env.TEST_SETTINGS = JSON.stringify({ ...s, expires: start - 1 })
  expect((await post()).status).toBe(404)
  expect(() => purchase.start()).toThrow()
})

function fixture() {
  const ok = async () => true
  const done = async () => {}
  return {
    verifyIsolation: vi.fn(ok),
    scheduleCleanup: vi.fn(done),
    createPrivateD1: vi.fn(async () => crypto.randomUUID()),
    createClosedWorker: vi.fn(done),
    createStripeTestDestination: vi.fn(done),
    bindDedicatedSecrets: vi.fn(done),
    verifyBindings: vi.fn(ok),
    openTestPath: vi.fn(done),
    closeTestPath: vi.fn(done),
    disableTestDestination: vi.fn(done),
    reconcile: vi.fn(ok),
    removeTestDestination: vi.fn(done),
    removeWorker: vi.fn(done),
    revokeDedicatedSecrets: vi.fn(done),
    removeD1: vi.fn(done),
    verifyAbsent: vi.fn(ok),
  }
}
it('requires isolation and an independent cleanup job before creating resources', async () => {
  const owner = fixture()
  owner.verifyIsolation.mockResolvedValueOnce(false)
  const job = vi.fn(async () => {})
  await expect(rehearse(owner, 'example', job)).rejects.toThrow()
  owner.scheduleCleanup.mockRejectedValueOnce(Error('unavailable'))
  await expect(rehearse(owner, 'example', job)).rejects.toThrow()
  expect(owner.createPrivateD1).not.toHaveBeenCalled()
  expect(job).not.toHaveBeenCalled()
})
it('closes both ends and preserves evidence when payment is uncertain', async () => {
  const owner = fixture()
  owner.reconcile.mockResolvedValueOnce(false)
  await expect(
    rehearse(owner, 'example', async () => {
      throw Error('interrupted')
    })
  ).rejects.toThrow('Reconciliation')
  expect(owner.closeTestPath).toHaveBeenCalledOnce()
  expect(owner.disableTestDestination).toHaveBeenCalledOnce()
  expect(owner.removeD1).not.toHaveBeenCalled()
})
it('tears down after a failed binding check and after success', async () => {
  const owner = fixture()
  const job = vi.fn(async () => {})
  owner.verifyBindings.mockResolvedValueOnce(false)
  await expect(rehearse(owner, 'example', job)).rejects.toThrow()
  expect(owner.openTestPath).not.toHaveBeenCalled()
  await rehearse(owner, 'example', job)
  expect(job).toHaveBeenCalledOnce()
  expect(owner.removeD1).toHaveBeenCalledTimes(2)
  expect(owner.verifyAbsent).toHaveBeenCalledTimes(2)
})
