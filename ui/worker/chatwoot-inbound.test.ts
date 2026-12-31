import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import {
  claimChatwootConversation,
  completeChatwootConversation,
  enqueueChatwootConversation,
  handleChatwootInbound,
  pruneChatwootWebhookReceipts,
  retryChatwootConversation,
} from './chatwoot-inbound'
import { consoleData } from './data'
import { pgDatabase, type ConsoleDb } from './db'
import worker, { type Env } from './index'
import { migratedD1 } from './pg/d1-migrated'
import { testPools } from './pg/test-pool'

const scope = { accountId: 42, inboxId: 7, conversationId: 113 }
const secret = 'fixture-signing-secret'
const event = {
  event: 'message_created',
  private: false,
  content: 'This message body must not be queued.',
  id: 53,
  account: { id: scope.accountId },
  inbox: { id: scope.inboxId },
  conversation: { id: scope.conversationId },
}

let fixture: Awaited<ReturnType<typeof migratedD1>>
let env: Env
let db: ConsoleDb

beforeAll(async () => {
  fixture = await migratedD1('chatwoot-inbound')
  env = {
    CHECKOUT_DB: fixture.d1,
    CHATWOOT_WEBHOOK_SECRET: secret,
    CHATWOOT_BRIDGE_ACCOUNT_ID: '42',
    CHATWOOT_BRIDGE_INBOX_IDS: '7,8',
  } as Env
  db = consoleData(env)!.system()
}, 60_000)

beforeEach(async () => {
  await db.prepare('DELETE FROM support_chatwoot_webhook_receipts').run()
  await db.prepare('DELETE FROM support_chatwoot_inbound').run()
})

afterAll(async () => {
  await fixture?.dispose()
})

function request(
  payload: unknown,
  signingKey = secret,
  now = Date.now(),
  deliveryId = crypto.randomUUID()
) {
  const timestamp = Math.floor(now / 1000)
  const body = JSON.stringify(payload)
  const signature = createHmac('sha256', signingKey)
    .update(`${timestamp}.${body}`)
    .digest('hex')
  return new Request('https://platform.example/webhooks/chatwoot', {
    method: 'POST',
    headers: {
      'X-Chatwoot-Timestamp': String(timestamp),
      'X-Chatwoot-Signature': `sha256=${signature}`,
      'X-Chatwoot-Delivery': deliveryId,
      'Content-Type': 'application/json',
    },
    body,
  })
}

it('queues only a signed, configured conversation through the Worker entry point', async () => {
  expect((await worker.fetch(request(event, 'incorrect'), env)).status).toBe(
    401
  )
  expect(
    (await worker.fetch(request({ ...event, private: true }), env)).status
  ).toBe(204)
  expect(
    (await worker.fetch(request({ ...event, inbox: { id: 10 } }), env)).status
  ).toBe(204)
  expect(await claimChatwootConversation(db)).toBeNull()

  expect((await worker.fetch(request(event), env)).status).toBe(204)
  expect((await worker.fetch(request(event), env)).status).toBe(204)
  const rows = await db
    .prepare(
      'SELECT account_id, inbox_id, conversation_id FROM support_chatwoot_inbound'
    )
    .all()
  expect(rows.results).toEqual([
    { account_id: 42, inbox_id: 7, conversation_id: 113 },
  ])
  const first = await claimChatwootConversation(db)
  expect(first).toMatchObject(scope)
  expect(await claimChatwootConversation(db)).toBeNull()
})

it('leaves a signal arriving during reconciliation ready for another pass', async () => {
  await enqueueChatwootConversation(db, scope, 100)
  const first = await claimChatwootConversation(db, 100, 30)
  expect(first).toMatchObject(scope)
  await enqueueChatwootConversation(db, scope, 101)
  expect(await claimChatwootConversation(db, 101, 30)).toBeNull()
  await completeChatwootConversation(db, first!)
  const second = await claimChatwootConversation(db, 101, 30)
  expect(second).toMatchObject(scope)
  expect(second!.revision).not.toBe(first!.revision)
  await completeChatwootConversation(db, second!)
  expect(await claimChatwootConversation(db, 101, 30)).toBeNull()
})

it('deduplicates a re-signed retry while leased and after completion', async () => {
  const now = Date.now()
  const delivery = crypto.randomUUID()
  const receive = (payload: unknown, at: number, id = delivery) =>
    handleChatwootInbound(request(payload, secret, at, id), env, () => db, at)
  const initial = await Promise.all([receive(event, now), receive(event, now)])
  expect(initial.map(({ status }) => status)).toEqual([204, 204])
  const first = await claimChatwootConversation(db, now)
  expect(first).toMatchObject(scope)
  expect((await receive(event, now + 1_000)).status).toBe(204)
  await completeChatwootConversation(db, first!)
  expect(await claimChatwootConversation(db, now + 1_000)).toBeNull()
  expect((await receive(event, now + 1_000, crypto.randomUUID())).status).toBe(
    204
  )
  expect((await receive(event, now + 2_000)).status).toBe(204)
  expect(await claimChatwootConversation(db, now + 2_000)).toBeNull()
  expect((await receive({ ...event, id: 54 }, now + 3_000)).status).toBe(204)
  expect(await claimChatwootConversation(db, now + 3_000)).toMatchObject(scope)
})

it('accepts a new delivery when an edited message returns to its original content', async () => {
  const now = Date.now()
  const first = { ...event, event: 'message_updated', content: 'Original' }
  const next = { ...first, content: 'Changed' }
  const revisions: string[] = []
  for (const [index, payload] of [first, next, first].entries()) {
    const at = now + index * 1_000
    const response = await handleChatwootInbound(
      request(payload, secret, at),
      env,
      () => db,
      at
    )
    expect(response.status).toBe(204)
    const claimed = await claimChatwootConversation(db, at)
    expect(claimed).toMatchObject(scope)
    revisions.push(claimed!.revision)
    await completeChatwootConversation(db, claimed!)
  }
  expect(new Set(revisions).size).toBe(3)
})

it('rolls receipts back with the queue write and deduplicates concurrent attempts on Postgres', async () => {
  const pools = await testPools()
  try {
    const system = pgDatabase(pools.system, { role: 'system' })
    const failing: ConsoleDb = {
      prepare: system.prepare.bind(system),
      batch: (statements) =>
        system.batch([...statements, system.prepare('SELECT 1 / 0')]),
    }
    const now = Date.now()
    const delivery = crypto.randomUUID()
    const receive = (data: ConsoleDb, at: number) =>
      handleChatwootInbound(
        request(event, secret, at, delivery),
        env,
        () => data,
        at
      )
    await expect(receive(failing, now)).rejects.toThrow('division by zero')
    expect(await claimChatwootConversation(system, now)).toBeNull()
    const attempts = await Promise.all([
      receive(system, now),
      receive(system, now + 1_000),
    ])
    expect(attempts.map(({ status }) => status)).toEqual([204, 204])
    const claim = await claimChatwootConversation(system, now + 1_000)
    expect(claim).toMatchObject(scope)
    await completeChatwootConversation(system, claim!)
    await receive(system, now + 2_000)
    expect(await claimChatwootConversation(system, now + 2_000)).toBeNull()
  } finally {
    await pools.pg.close()
  }
}, 60_000)

it('removes expired receipts and accepts a freshly signed event after retention ends', async () => {
  const now = Date.now()
  const receive = (at: number) =>
    handleChatwootInbound(request(event, secret, at), env, () => db, at)
  await receive(now)
  await completeChatwootConversation(
    db,
    (await claimChatwootConversation(db, now))!
  )
  const nextDay = now + 24 * 60 * 60_000
  await pruneChatwootWebhookReceipts(db, nextDay - 1)
  const count = () =>
    db
      .prepare(
        'SELECT COUNT(*) AS count FROM support_chatwoot_webhook_receipts'
      )
      .first()
  expect(await count()).toMatchObject({ count: 2 })
  await pruneChatwootWebhookReceipts(db, nextDay)
  expect(await count()).toMatchObject({ count: 0 })
  expect((await receive(nextDay)).status).toBe(204)
  expect(await claimChatwootConversation(db, nextDay)).toMatchObject(scope)
})

it('recovers an expired lease and ignores stale completion and retry calls', async () => {
  await enqueueChatwootConversation(db, scope, 100)
  const expired = await claimChatwootConversation(db, 100, 30)
  expect(await claimChatwootConversation(db, 129, 30)).toBeNull()

  const current = await claimChatwootConversation(db, 130, 30)
  expect(current).toMatchObject(scope)
  expect(current!.leaseToken).not.toBe(expired!.leaseToken)
  await completeChatwootConversation(db, expired!)
  await retryChatwootConversation(db, expired!, 9_000)
  expect(await claimChatwootConversation(db, 131, 30)).toBeNull()

  await retryChatwootConversation(db, current!, 200)
  expect(await claimChatwootConversation(db, 199, 30)).toBeNull()
  expect(await claimChatwootConversation(db, 200, 30)).toMatchObject(scope)
})

it('grants exactly one lease to concurrent claimants', async () => {
  await enqueueChatwootConversation(db, scope, 100)
  const claims = await Promise.all([
    claimChatwootConversation(db, 100, 30),
    claimChatwootConversation(db, 100, 30),
  ])
  expect(claims.filter(Boolean)).toHaveLength(1)
})

it('preserves the availability of a newer webhook after a failed reconciliation', async () => {
  await enqueueChatwootConversation(db, scope, 100)
  const first = await claimChatwootConversation(db, 100, 30)
  await enqueueChatwootConversation(db, scope, 101)
  await retryChatwootConversation(db, first!, 3_000)
  const next = await claimChatwootConversation(db, 101, 30)
  expect(next?.revision).not.toBe(first?.revision)
  expect(next).toMatchObject(scope)
})
