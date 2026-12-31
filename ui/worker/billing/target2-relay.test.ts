import { afterEach, expect, it, vi } from 'vitest'
import type { Env } from '../index'
import { installation } from '../installation'
import {
  Target2Pair,
  Pair,
  boxPath,
  gatewayPath,
  connectTrial,
} from './target2-relay'

const order = '11111111-1111-4111-8111-111111111111'
const hold = '22222222-2222-4222-8222-222222222222'
const uid = '33333333-3333-4333-8333-333333333333'
const id = '44444444-4444-4444-8444-444444444444'
const candidate = 'a'.repeat(40)
const request = { id, op: 'respond', text: 'question' }
const answer = { id, op: 'reply', text: 'answer' }
function socket() {
  const on = new Map<string, (e: unknown) => void>()
  const peer = {
    accept: vi.fn(),
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: (name: string, f: (e: unknown) => void) =>
      on.set(name, f),
  }
  return {
    ...peer,
    socket: peer as unknown as WebSocket,
    emit: async (m: unknown) => {
      on.get('message')?.({ data: JSON.stringify(m) })
      await Promise.resolve()
    },
    drop: () => on.get('close')?.({}),
  }
}
function pair() {
  vi.useFakeTimers()
  const check = vi.fn(async () => true)
  const pin = { order, hold, candidate, expires: Date.now() + 90000 }
  const pair = new Pair(pin, check)
  const box = socket(),
    gw = socket()
  expect(pair.join('gateway', gw.socket)).toBe(true)
  expect(pair.join('box', box.socket)).toBe(true)
  expect(box.send).toHaveBeenCalledWith(JSON.stringify({ op: 'ready', ...pin }))
  return { pair, check, box, gw }
}
afterEach(() => vi.useRealTimers())
it('pairs once and closes both sides after one correlated answer', async () => {
  const { pair: p, check, box, gw } = pair()
  expect(p.join('box', socket().socket)).toBe(false)
  expect(p.join('gateway', socket().socket)).toBe(false)
  await box.emit(request)
  expect(JSON.parse(gw.send.mock.lastCall![0])).toEqual(request)
  await gw.emit(answer)
  expect(JSON.parse(box.send.mock.lastCall![0])).toEqual(answer)
  expect(check).toHaveBeenCalledTimes(2)
  expect(box.close).toHaveBeenCalledOnce()
  expect(gw.close).toHaveBeenCalledOnce()
  expect(p.join('gateway', socket().socket)).toBe(false)
})
it.each([
  answer,
  { ...request, url: 'https://example.org' },
  { ...request, text: 'x'.repeat(32769) },
  { ...request, id: 'not-id' },
  { ...request, headers: {} },
  { ...request, text: [] },
])('rejects invalid requests without forwarding', async (invalid) => {
  const { box, gw } = pair()
  await box.emit(invalid)
  expect(gw.send).toHaveBeenCalledOnce()
  expect(gw.close).toHaveBeenCalledOnce()
})
it('drops a second request or unrelated answer', async () => {
  for (const side of ['box', 'gateway']) {
    const { box, gw } = pair()
    await box.emit(request)
    if (side === 'box') await box.emit(request)
    else await gw.emit({ ...answer, id: uid })
    expect(gw.send).toHaveBeenCalledTimes(2)
    expect(box.send).toHaveBeenCalledOnce()
    expect(gw.close).toHaveBeenCalledOnce()
  }
})
it('ends the other peer on disconnect, removal, deadline or a failed read', async () => {
  for (const cause of ['drop', 'removed', 'expired', 'failed']) {
    const { check, box, gw } = pair()
    if (cause === 'drop') box.drop()
    if (cause === 'removed') check.mockResolvedValue(false)
    if (cause === 'expired') vi.advanceTimersByTime(90000)
    if (cause === 'failed') check.mockRejectedValue(new Error())
    await box.emit(request)
    expect(gw.send).toHaveBeenCalledOnce()
    expect(gw.close).toHaveBeenCalledOnce()
  }
})
it('requires distinct service identities and chooses them by exact path', async () => {
  const now = Date.now()
  const env = {
    TARGET2_HOLD: hold,
    TARGET2_PAIR: {},
    TARGET2_BOX_AUD: 'box',
    TARGET2_BOX_CLIENT: 'b',
    RUNNER_ACCESS_AUD: 'runner',
    RUNNER_CLIENT_ID: 'g',
    ACCESS_TEAM_DOMAIN: 'example.org',
    PAYG_TEST_SETTINGS: JSON.stringify({
      order,
      uid,
      account: installation.trialAccount,
      candidate,
      start: now - 100,
      expires: now + 3000000,
    }),
  } as unknown as Env
  const verify = vi.fn(async () => {
    throw Error('untrusted')
  })
  for (const path of [boxPath, gatewayPath]) {
    const req = new Request('https://platform.arcforge.au' + path, {
      headers: { upgrade: 'websocket' },
    })
    for (const invalid of [
      {},
      { ...env, TARGET2_BOX_CLIENT: 'g' },
      { ...env, TARGET2_BOX_AUD: 'runner' },
      { ...env, CONSOLE_WRITE_FREEZE: 'true' },
      { ...env, TARGET2_HOLD: order },
    ]) {
      verify.mockClear()
      expect((await connectTrial(req, invalid as Env, verify)).status).toBe(404)
      expect(verify).not.toHaveBeenCalled()
    }
    expect((await connectTrial(req, env, verify)).status).toBe(404)
    expect(verify).toHaveBeenCalledWith(req, {
      teamDomain: 'example.org',
      audience: path === boxPath ? 'box' : 'runner',
      clientId: path === boxPath ? 'b' : 'g',
    })
  }
})

it('upgrades two authenticated sessions on one object and refuses a removed order', async () => {
  const peers: ReturnType<typeof socket>[] = []
  const original = Response
  vi.stubGlobal(
    'Response',
    class {
      status: number
      constructor(_: unknown, init: ResponseInit) {
        this.status = init.status!
      }
    }
  )
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0 = {}
      1 = socket().socket
      constructor() {
        const edge = socket()
        this[1] = edge.socket
        peers.push(edge)
      }
    }
  )
  try {
    const start = Math.floor(Date.now() / 1000) * 1000
    const first = vi.fn().mockResolvedValue({ ok: 1 })
    const bind = vi.fn(() => ({ first }))
    const get = vi.fn(() => ({
      fetch: (url: string, init: RequestInit) =>
        object.fetch(new Request(url, init)),
    }))
    const env = {
      TARGET2_HOLD: hold,
      TARGET2_PAIR: { idFromName: () => order, get },
      TARGET2_BOX_AUD: 'box',
      TARGET2_BOX_CLIENT: 'b',
      RUNNER_ACCESS_AUD: 'runner',
      RUNNER_CLIENT_ID: 'g',
      ACCESS_TEAM_DOMAIN: 'example.org',
      PAYG_TEST_SETTINGS: JSON.stringify({
        order,
        uid,
        account: installation.trialAccount,
        candidate,
        start,
        expires: start + 3000000,
        price: 'price_test',
        usageProduct: id,
        stripeAccount: 'acct_test',
        hourlyE8: 1000,
        holdE8: 5000,
      }),
      CHECKOUT_ORIGIN: 'https://platform.arcforge.au',
      CHECKOUT_DB: { prepare: () => ({ bind }) },
      PAYG_TEST_DB: {},
      PAYG_TEST_STRIPE: 'rk_test_' + 'a'.repeat(32),
      PAYG_TEST_SIGNATURE: 'whsec_' + 'a'.repeat(32),
      PAYG_TEST_METER: 'testmeter',
    } as unknown as Env
    const object = new Target2Pair(
      { id: order } as unknown as DurableObjectState,
      env
    )
    const verify = vi.fn(async () => {})
    const connect = (path: string) =>
      connectTrial(
        new Request('https://platform.arcforge.au' + path, {
          headers: { upgrade: 'websocket' },
        }),
        env,
        verify
      )
    for (let i = 0; i < 2; i++) {
      expect((await connect(gatewayPath)).status).toBe(101)
      expect((await connect(boxPath)).status).toBe(101)
      await peers[i * 2 + 1].emit(request)
      await vi.waitFor(() => expect(peers[i * 2].send).toHaveBeenCalledTimes(2))
      await peers[i * 2].emit(answer)
      await vi.waitFor(() =>
        expect(peers[i * 2 + 1].close).toHaveBeenCalledOnce()
      )
    }
    expect(verify).toHaveBeenCalledTimes(4)
    first.mockResolvedValue(null)
    expect((await connect(boxPath)).status).toBe(404)
    expect(peers.length).toBe(4)
  } finally {
    vi.unstubAllGlobals()
    expect(Response).toBe(original)
  }
})
