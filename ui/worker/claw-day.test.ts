import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { chargeClawDay, creditLeftCents } from './claw-day'
import { d1Data } from './db'
import { computerDays } from './routes/spend'

// A real D1 (Miniflare) and a fake Metronome ingest endpoint.
let mf: Miniflare
let db: D1Database
const sent: { transaction_id: string; customer_id: string }[] = []
let ingestStatus = 200
const metronome = async (_method: string, path: string, body?: unknown) => {
  expect(path).toBe('/v1/ingest')
  if (ingestStatus !== 200) return { status: ingestStatus, data: null }
  sent.push(...(body as typeof sent))
  return { status: 200, data: null }
}
const NOW = Date.UTC(2026, 10, 12, 16)
const day = (d: string, clawId = 'claw-1') => ({
  accountId: 'c7k2mq',
  clawId,
  day: d,
  cents: 1091,
  now: NOW,
})

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'credits',
          modules: true,
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { DB: 'credits' },
        },
      ],
    })
  )
  db = (await mf.getD1Database('DB', 'credits')) as unknown as D1Database
  for (const file of ['0004_credit_topups.sql', '0006_credit_usage.sql']) {
    const sql = readFileSync(`worker/migrations/${file}`, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    await db.batch(
      sql
        .split(';')
        .filter((s) => s.trim())
        .map((s) => db.prepare(s))
    )
  }
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})
beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM credit_usage'),
    db.prepare('DELETE FROM credit_topups'),
  ])
  sent.length = 0
  ingestStatus = 200
})

// A paid A$50 top-up: A$45.45 of credit, GST excluded.
async function topUp(paidAt = NOW - 3600000, commit: string | null = 'c-1') {
  await db
    .prepare(
      "INSERT INTO credit_topups(id, account_id, created_by, sku, price_id, price_cents, commit_cents, created_at, session_id, paid_at, commit_id) VALUES (?, 'c7k2mq', 'u-1', 'credits-50', 'price_x', 5000, 4545, ?, ?, ?, ?)"
    )
    .bind(crypto.randomUUID(), paidAt, crypto.randomUUID(), paidAt, commit)
    .run()
}

describe('claw day charge and the stop at zero', () => {
  it('groups computer spend by service day and excludes other accounts and old days', async () => {
    for (const [id, account] of [
      ['one-2026-11-15', 'c7k2mq'],
      ['two-2026-11-15', 'c7k2mq'],
      ['three-2026-11-15', 'c11111'],
      ['four-2026-11-08', 'c7k2mq'],
    ]) {
      await db
        .prepare(
          "INSERT INTO credit_usage(transaction_id,account_id,kind,cents,created_at) VALUES (?,?,'claw_day',100,?)"
        )
        .bind('clawday-' + id, account, NOW)
        .run()
    }
    const data = await d1Data(db).forAccount('c7k2mq')
    const result = await computerDays(
      data,
      'c7k2mq',
      '7',
      Date.UTC(2026, 10, 15)
    )
    expect(result.days).toEqual([
      { date: '2026-11-15', computerCents: 200, pending: true },
    ])
    expect(
      (await computerDays(data, 'c7k2mq', 'all', Date.UTC(2026, 10, 15))).days
    ).toHaveLength(2)
  })
  it('charges each claw day once and stops when the credit is short', async () => {
    await topUp()
    // A$45.45 pays four days of A$10.91 (A$43.64); the fifth is short.
    for (const d of ['2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15'])
      expect(await chargeClawDay(db, metronome, day(d))).toBe('charged')
    expect(await chargeClawDay(db, metronome, day('2026-11-12'))).toBe(
      'already'
    )
    expect(await chargeClawDay(db, metronome, day('2026-11-16'))).toBe('short')
    expect(sent.map((e) => e.transaction_id)).toEqual([
      'clawday-claw-1-2026-11-12',
      'clawday-claw-1-2026-11-13',
      'clawday-claw-1-2026-11-14',
      'clawday-claw-1-2026-11-15',
    ])
    expect(sent.every((e) => e.customer_id === 'c7k2mq')).toBe(true)
    expect(await creditLeftCents(db, 'c7k2mq', NOW)).toBe(4545 - 4 * 1091)
    // A new top-up lets the claw start again.
    await topUp()
    expect(await chargeClawDay(db, metronome, day('2026-11-16'))).toBe(
      'charged'
    )
  })

  it('counts a charge before it is sent, and a retry sends the same event', async () => {
    await topUp()
    ingestStatus = 503
    await expect(
      chargeClawDay(db, metronome, day('2026-11-12'))
    ).rejects.toThrow()
    expect(await creditLeftCents(db, 'c7k2mq', NOW)).toBe(4545 - 1091)
    ingestStatus = 200
    expect(await chargeClawDay(db, metronome, day('2026-11-12'))).toBe(
      'charged'
    )
    expect(await chargeClawDay(db, metronome, day('2026-11-12'))).toBe(
      'already'
    )
    expect(sent).toHaveLength(1)
  })

  it('counts no credit that is not in Metronome yet or has ended', async () => {
    await topUp(NOW - 3600000, null)
    await topUp(NOW - 2 * 365.25 * 24 * 3600000 - 3600000)
    expect(await creditLeftCents(db, 'c7k2mq', NOW)).toBe(0)
    expect(await chargeClawDay(db, metronome, day('2026-11-12'))).toBe('short')
    expect(sent).toHaveLength(0)
  })

  it('refuses a malformed claw day', async () => {
    await topUp()
    for (const bad of [
      { ...day('2026-11-12'), day: '12 Nov' },
      { ...day('2026-11-12'), clawId: 'a b' },
      { ...day('2026-11-12'), cents: 0 },
    ])
      await expect(chargeClawDay(db, metronome, bad)).rejects.toThrow()
    expect(sent).toHaveLength(0)
  })
})
