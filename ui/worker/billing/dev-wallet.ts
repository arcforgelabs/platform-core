import type { ConsoleDb } from '../db'
import { json } from '../routes/context'

export const walletSchema =
  'CREATE TABLE IF NOT EXISTS dev_wallet (slot INTEGER PRIMARY KEY CHECK(slot=1), stamp INTEGER NOT NULL, body TEXT NOT NULL)'
type Scope = {
  account_id: string
  buyer_uid: string
  order_id: string
  box_id: string
}
const services = ['ai', 'compute', 'storage', 'access'] as const
type Service = (typeof services)[number]
const DAY = 86400000
type Snapshot = Scope & {
  currency: string
  asOf: number
  expiresAt: number
  prepaidE8: number
  heldE8: number
  settledNotPostedE8: number
  postedE8: number
  usage: [number, Service, number, number][]
}
const unsigned = (n: number) => Number.isSafeInteger(n) && n >= 0
const unavailable = () => json({ error: 'Wallet unavailable' }, 503)

function valid(s: Snapshot, p: Scope, now: number) {
  return (
    Object.keys(s).length === 12 &&
    s.account_id === p.account_id &&
    s.buyer_uid === p.buyer_uid &&
    s.order_id === p.order_id &&
    s.box_id === p.box_id &&
    s.currency === 'AUD' &&
    [
      s.asOf,
      s.expiresAt,
      s.prepaidE8,
      s.heldE8,
      s.settledNotPostedE8,
      s.postedE8,
      s.prepaidE8 + s.postedE8,
    ].every(unsigned) &&
    s.asOf <= now &&
    now < s.expiresAt &&
    s.expiresAt - s.asOf <= 30000 &&
    s.heldE8 + s.settledNotPostedE8 <= s.prepaidE8 &&
    validUsage(s)
  )
}

// One compact row per UTC day and service, with pending and posted AUD E8.
// D1 only caches the private writer's view. It cannot authorize spending.
function validUsage(s: Snapshot) {
  if (!Array.isArray(s.usage) || s.usage.length > 512) return false
  let pending = 0,
    posted = 0
  const seen = new Set<string>()
  for (const row of s.usage) {
    if (!Array.isArray(row) || row.length !== 4) return false
    const [day, service, unposted, billed] = row
    if (
      !unsigned(day) ||
      day > Math.floor(s.asOf / DAY) ||
      !services.includes(service) ||
      !unsigned(unposted) ||
      !unsigned(billed) ||
      !unsigned(unposted + billed) ||
      !(unposted + billed)
    )
      return false
    const key = day + '-' + service
    if (seen.has(key)) return false
    seen.add(key)
    pending += unposted
    posted += billed
  }
  return pending === s.settledNotPostedE8 && posted === s.postedE8
}

function dailyUsage(s: Snapshot, range: string, end: number) {
  const last = Math.floor(end / DAY)
  const first = range === 'all' ? 0 : last - Number(range) + 1
  type Day = { pending: boolean } & Partial<Record<Service, number>>
  const totals = new Map<number, Day>()
  for (const [day, service, pending, posted] of s.usage) {
    if (day < first || day > last) continue
    const row: Day = totals.get(day) ?? { pending: false }
    row.pending ||= pending > 0
    row[service] = (pending + posted) / 1000000
    totals.set(day, row)
  }
  return [...totals]
    .sort(([a], [b]) => a - b)
    .map(([day, row]) => ({
      date: new Date(day * DAY).toISOString().slice(0, 10),
      computersMinor: row.compute ?? null,
      tokensMinor: row.ai ?? null,
      backupsMinor: row.storage ?? null,
      accessMinor: row.access ?? null,
      tokenUnits: null,
      meters: [],
      pending: row.pending,
    }))
}

export function wallet(db: ConsoleDb, p: Scope) {
  return {
    async publish(input: Record<string, unknown>) {
      const s = input as Snapshot
      if (!valid(s, p, Date.now()))
        return json({ error: 'Invalid snapshot' }, 400)
      const body = JSON.stringify(s)
      await db.batch([
        db.prepare(walletSchema),
        db
          .prepare(
            'INSERT INTO dev_wallet VALUES(1,?,?) ON CONFLICT(slot) DO UPDATE SET stamp=excluded.stamp, body=excluded.body WHERE excluded.stamp>dev_wallet.stamp'
          )
          .bind(s.asOf, body),
      ])
      const saved = await db
        .prepare('SELECT body FROM dev_wallet WHERE slot=1')
        .first<{ body: string }>()
      return saved?.body === body
        ? json({ asOf: s.asOf })
        : json({ error: 'Snapshot superseded' }, 409)
    },
    async view(uid: string, kind: string, range = '30', through = Date.now()) {
      if (uid !== p.buyer_uid) return json({ error: 'Forbidden' }, 403)
      const accountId = p.account_id
      if (kind === 'statement') return json({ state: 'wallet', accountId })
      try {
        const row = await db
          .prepare('SELECT body FROM dev_wallet WHERE slot=1')
          .first<{ body: string }>()
        if (!row) return unavailable()
        const s = JSON.parse(row.body) as Snapshot
        if (!valid(s, p, Date.now())) return unavailable()
        const {
          currency,
          asOf,
          expiresAt,
          prepaidE8,
          heldE8,
          settledNotPostedE8,
        } = s
        if (kind === 'funding')
          return json({
            accountId,
            currency,
            asOf,
            expiresAt,
            revision: String(asOf),
            state: 'verified',
            prepaidE8,
            heldE8,
            settledNotPostedE8,
            availableE8: prepaidE8 - heldE8 - settledNotPostedE8,
          })
        const end = Math.min(through, asOf)
        const days = dailyUsage(s, range, end)
        return json({
          version: 1,
          accountId,
          currency,
          timeZone: 'UTC',
          through: end,
          nextCursor: days.length > 365 ? days[days.length - 365].date : null,
          days: days.slice(-365),
        })
      } catch {
        return unavailable()
      }
    },
  }
}
