import type { ConsoleDb } from '../db'
import type { computerDays } from '../routes/spend'
import { pilotFor } from './reconcile'
import type { UsageMeter } from './usage-contract'

type Charge = {
  accountId: string
  eventId: string
  service: 'tokens' | 'backups'
  serviceDay: string
  currency: 'AUD'
  amountMinor: number
  units: number
  pending: boolean
}
const insert = `INSERT INTO billing_usage(account_id,event_id,service_day,service,amount_minor,units,pending)
VALUES(?,?,?,?,?,?,?) ON CONFLICT(event_id) DO NOTHING`
const confirm = `UPDATE billing_usage SET pending=0 WHERE account_id=? AND event_id=? AND service_day=? AND service=? AND amount_minor=? AND units=? AND pending=1`
const matches = `SELECT pending FROM billing_usage WHERE account_id=? AND event_id=? AND service_day=? AND service=? AND amount_minor=? AND units=?`
const aggregate = `SELECT service_day,
SUM(CASE WHEN service='tokens' THEN amount_minor END) AS tokens,
SUM(CASE WHEN service='backups' THEN amount_minor END) AS backups,
SUM(CASE WHEN service='tokens' THEN units END) AS token_units,
SUM(CASE WHEN service='backups' THEN units END) AS backup_units,
MAX(pending) AS pending FROM billing_usage
WHERE account_id=? AND service_day BETWEEN ? AND ?
GROUP BY service_day ORDER BY service_day DESC LIMIT 366`

// Internal, independently rated test events only. Service days are UTC.
// A correction has its own stable event ID and signed delta. Replaying a
// pending event cannot revert a confirmation or change an amount.
export async function recordCharge(
  db: ConsoleDb,
  setting: string | undefined,
  c: Charge
) {
  const pilot = pilotFor(c.accountId, setting)
  if (!pilot || pilot.live) throw new Error('unavailable')
  if (
    !c.eventId ||
    !['tokens', 'backups'].includes(c.service) ||
    c.currency !== 'AUD' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(c.serviceDay) ||
    !Number.isFinite(Date.parse(c.serviceDay)) ||
    new Date(c.serviceDay).toISOString().slice(0, 10) !== c.serviceDay ||
    Date.parse(c.serviceDay) > Date.now() ||
    !Number.isSafeInteger(c.amountMinor) ||
    !Number.isSafeInteger(c.units) ||
    typeof c.pending !== 'boolean'
  )
    throw new Error('invalid')
  const args = [
    c.accountId,
    c.eventId,
    c.serviceDay,
    c.service,
    c.amountMinor,
    c.units,
  ]
  const writes = [db.prepare(insert).bind(...args, Number(c.pending))]
  if (!c.pending) writes.push(db.prepare(confirm).bind(...args))
  const result = await db.batch<{ pending: number }>([
    ...writes,
    db.prepare(matches).bind(...args),
  ])
  if (!result.at(-1)?.results.length) throw new Error('conflict')
}

type Day = {
  meters?: UsageMeter[]
  date: string
  computersMinor: number | null
  tokensMinor: number | null
  backupsMinor: number | null
  tokenUnits: number | null
  backupUnits: number | null
  pending: boolean
}
type Row = {
  service_day: string
  tokens: number | null
  backups: number | null
  token_units: number | null
  backup_units: number | null
  pending: number
}
function amount(v: number | null) {
  if (v !== null && !Number.isSafeInteger(v)) throw new Error('invalid')
  return v
}

// Only called after owner authorization. Union the two independently paged
// sources before selecting the oldest visible cursor, retaining missing days.
export async function usagePage(
  accountId: string,
  now: number,
  range: string,
  computers: Awaited<ReturnType<typeof computerDays>>,
  db?: ConsoleDb
) {
  const days = new Map<string, Day>()
  for (const day of computers.days)
    days.set(day.date, {
      date: day.date,
      computersMinor: day.computerCents,
      pending: day.pending,
      tokensMinor: null,
      backupsMinor: null,
      tokenUnits: null,
      backupUnits: null,
    })
  const start =
    range === 'all'
      ? '0001-01-01'
      : new Date(now - (Number(range) - 1) * 86400000)
          .toISOString()
          .slice(0, 10)
  if (db) {
    const rows = await db
      .prepare(aggregate)
      .bind(accountId, start, computers.through)
      .all<Row>()
    for (const row of rows.results) {
      const prior = days.get(row.service_day)
      days.set(row.service_day, {
        date: row.service_day,
        computersMinor: prior?.computersMinor ?? null,
        tokensMinor: amount(row.tokens),
        backupsMinor: amount(row.backups),
        tokenUnits: amount(row.token_units),
        backupUnits: amount(row.backup_units),
        pending: Boolean(prior?.pending || row.pending),
      })
    }
  }
  const visible = Array.from(days.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-365)
  return {
    version: 1,
    accountId,
    currency: computers.currency,
    timeZone: 'UTC',
    through: now,
    nextCursor: computers.more || days.size > 365 ? visible[0].date : null,
    days: visible,
  }
}
