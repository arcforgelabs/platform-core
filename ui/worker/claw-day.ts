// The claw day charge and the stop at zero (credits design, build step 4).
// A pay-as-you-go claw costs one claw day for each UTC day it runs. Before
// each day the check asks: is the credit left at least one claw day? If yes,
// one claw_day event goes to Metronome. If no, the caller pauses the claw.
// Metronome never blocks use, so this check is the stop.
//
// The credit left is counted here, not read from Metronome, because
// Metronome counts use some minutes late: paid commits that have not ended,
// less every use row written (sent or not). A row is written before its
// event, so two charges for the same claw and day are one charge.
import type { metronomeClient } from './credits'
import type { ConsoleDb } from './db'

export type ClawDay = {
  accountId: string
  clawId: string
  // The UTC day, YYYY-MM-DD.
  day: string
  // One claw day, GST excluded (the draft price is A$12 with GST: 1091).
  cents: number
  now: number
}
export type ClawDayResult = 'charged' | 'already' | 'short'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const CLAW = /^[A-Za-z0-9-]{1,64}$/
const TWO_YEARS_MS = 2 * 365.25 * 24 * 3600 * 1000

export async function creditLeftCents(
  db: ConsoleDb,
  accountId: string,
  now: number
): Promise<number> {
  // A commit lasts 2 years from the hour it was paid (credits.ts); a day
  // early here is safe, because the check then stops sooner, never later.
  const bought = await db
    .prepare(
      'SELECT COALESCE(SUM(commit_cents), 0) AS c FROM credit_topups WHERE account_id = ? AND commit_id IS NOT NULL AND paid_at > ?'
    )
    .bind(accountId, now - TWO_YEARS_MS + 24 * 3600 * 1000)
    .first<number>('c')
  const used = await db
    .prepare(
      'SELECT COALESCE(SUM(cents), 0) AS c FROM credit_usage WHERE account_id = ?'
    )
    .bind(accountId)
    .first<number>('c')
  return (bought ?? 0) - (used ?? 0)
}

export async function chargeClawDay(
  db: ConsoleDb,
  metronome: ReturnType<typeof metronomeClient>,
  input: ClawDay
): Promise<ClawDayResult> {
  if (
    !DAY.test(input.day) ||
    !CLAW.test(input.clawId) ||
    !Number.isSafeInteger(input.cents) ||
    input.cents <= 0
  )
    throw new Error('Invalid claw day')
  const id = `clawday-${input.clawId}-${input.day}`
  const row = await db
    .prepare('SELECT sent_at FROM credit_usage WHERE transaction_id = ?')
    .bind(id)
    .first<{ sent_at: number | null }>()
  if (row?.sent_at) return 'already'
  if (!row) {
    if ((await creditLeftCents(db, input.accountId, input.now)) < input.cents)
      return 'short'
    await db
      .prepare(
        "INSERT INTO credit_usage(transaction_id, account_id, kind, cents, created_at) VALUES (?, ?, 'claw_day', ?, ?) ON CONFLICT(transaction_id) DO NOTHING"
      )
      .bind(id, input.accountId, input.cents, input.now)
      .run()
  }
  // The same transaction ID on a retry: Metronome keeps one event.
  const sent = await metronome('POST', '/v1/ingest', [
    {
      transaction_id: id,
      customer_id: input.accountId,
      event_type: 'claw_day',
      timestamp: new Date(input.now).toISOString(),
      properties: { claw_id: input.clawId, day: input.day },
    },
  ])
  if (sent.status !== 200) throw new Error('Claw day not sent yet')
  await db
    .prepare(
      'UPDATE credit_usage SET sent_at = ? WHERE transaction_id = ? AND sent_at IS NULL'
    )
    .bind(input.now, id)
    .run()
  return 'charged'
}
