import { devCreditData, type DataEnv } from '../data'
import type { ConsoleDb } from '../db'
import { installation } from '../installation'
import { json } from '../routes/context'
import { wallet } from './dev-wallet'

// Only the authenticated runner's first valid quote can initialize the dedicated
// database. Keep the schema in lockstep with dev-credit.sql (verified in tests).
export const devOrderSchema = `CREATE TABLE IF NOT EXISTS dev_credit_order (
  slot INTEGER PRIMARY KEY CHECK(slot = 1),
  quote TEXT NOT NULL,
  agent_name TEXT,
  backups INTEGER CHECK(backups IN (0,1)),
  requested_ms INTEGER,
  claimed_ms INTEGER,
  CHECK ((agent_name IS NULL) = (requested_ms IS NULL)),
  CHECK ((backups IS NULL) = (requested_ms IS NULL)),
  CHECK (claimed_ms IS NULL OR requested_ms IS NOT NULL)
)`

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const fields = [
  'account_id',
  'buyer_uid',
  'box_id',
  'order_id',
  'quote_id',
  'currency',
  'hourly_e8',
  'backup_hourly_e8',
  'available_e8',
  'issued_ms',
  'expires_ms',
  'duration_minutes',
  'server_label',
] as const
type Quote = {
  account_id: string
  buyer_uid: string
  box_id: string
  order_id: string
  quote_id: string
  currency: string
  hourly_e8: number
  backup_hourly_e8: number | null
  available_e8: number
  issued_ms: number
  expires_ms: number
  duration_minutes: number
  server_label: string
}
type Pin = Pick<Quote, 'account_id' | 'buyer_uid' | 'box_id' | 'order_id'> & {
  backup_hourly_e8?: number | null
}
type Row = {
  quote: string
  agent_name: string | null
  backups: number | null
  requested_ms: number | null
  claimed_ms: number | null
}
type Input = Record<string, unknown>
const bad = () =>
  json(
    {
      error:
        'Credit order unavailable. Check the current order before trying again.',
    },
    409
  )
const money = (n: number) =>
  Number.isSafeInteger(n) &&
  n > 0 &&
  n <= Math.floor(Number.MAX_SAFE_INTEGER / 120)
function valid(q: Quote, p: Pin) {
  return (
    Object.keys(q).length === fields.length &&
    fields.every((k) => Object.hasOwn(q, k)) &&
    q.account_id === p.account_id &&
    q.buyer_uid === p.buyer_uid &&
    q.box_id === p.box_id &&
    q.order_id === p.order_id &&
    typeof q.quote_id === 'string' &&
    /^[0-9a-f]{64}$/.test(q.quote_id) &&
    q.currency === 'AUD' &&
    money(q.hourly_e8) &&
    // Both the reviewed deployment and the wallet must support this exact rate.
    q.backup_hourly_e8 === (p.backup_hourly_e8 ?? null) &&
    (q.backup_hourly_e8 === null || money(q.backup_hourly_e8)) &&
    Number.isSafeInteger(q.available_e8) &&
    q.available_e8 >= 0 &&
    Number.isSafeInteger(q.duration_minutes) &&
    q.duration_minutes >= 1 &&
    q.duration_minutes <= 60 &&
    Number.isSafeInteger(q.issued_ms) &&
    Number.isSafeInteger(q.expires_ms) &&
    q.issued_ms > 0 &&
    q.expires_ms > q.issued_ms &&
    q.expires_ms - q.issued_ms <= 900000 &&
    typeof q.server_label === 'string' &&
    q.server_label.trim() === q.server_label &&
    /^[ -~]{1,64}$/.test(q.server_label)
  )
}
const active = (q: Quote, now: number) =>
  q.issued_ms <= now && q.expires_ms > now
const state = (row: Row) =>
  row.claimed_ms !== null
    ? 'claimed'
    : row.requested_ms !== null
      ? 'requested'
      : 'offered'
function receipt(q: Quote, row: Row) {
  return json({ order_id: q.order_id, quote_id: q.quote_id, state: state(row) })
}
export const devAccount = installation.devAccount
export function devCredit(env: DataEnv) {
  const db = devCreditData(env)
  if (!db || !env.DEV_CREDIT_SETTINGS) return
  const p = JSON.parse(env.DEV_CREDIT_SETTINGS) as Pin
  if (
    p.account_id !== devAccount ||
    typeof p.buyer_uid !== 'string' ||
    !uuid.test(p.buyer_uid) ||
    typeof p.order_id !== 'string' ||
    !uuid.test(p.order_id) ||
    p.order_id === p.buyer_uid ||
    typeof p.box_id !== 'string' ||
    !/^b[0-9a-hjkmnp-tv-z]{5}$/.test(p.box_id)
  )
    return
  return ledger(db, p)
}
function ledger(db: ConsoleDb, p: Pin) {
  async function read() {
    const row = await db
      .prepare('SELECT * FROM dev_credit_order WHERE slot=1')
      .first<Row>()
    if (!row) return null
    const q = JSON.parse(row.quote) as Quote
    if (!valid(q, p)) throw Error('Credit order binding changed')
    return { row, q }
  }
  return {
    wallet: wallet(db, p),
    async owner(uid: string, input?: Input) {
      if (uid !== p.buyer_uid) return bad()
      const current = await read()
      if (!current) return bad()
      const { q, row } = current
      if (!input) {
        return json({
          products: [],
          credit: {
            account: q.account_id,
            order: q.order_id,
            quote: q.quote_id,
            server: q.server_label,
            hourlyE8: q.hourly_e8,
            backupHourlyE8: q.backup_hourly_e8,
            availableE8: q.available_e8,
            minutes: q.duration_minutes,
            expires: q.expires_ms,
            state:
              row.requested_ms === null && !active(q, Date.now())
                ? 'expired'
                : state(row),
            name: row.agent_name,
            backups: row.backups === 1,
          },
        })
      }
      if (
        Object.keys(input).length !== 5 ||
        input.sku !== 'dev-credit' ||
        input.request_id !== q.order_id ||
        input.quote_id !== q.quote_id ||
        typeof input.backups !== 'boolean' ||
        typeof input.agent_name !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$/.test(input.agent_name) ||
        input.agent_name.trim() !== input.agent_name
      )
        return bad()
      if (input.backups && q.backup_hourly_e8 === null) return bad()
      const hourly = q.hourly_e8 + (input.backups ? q.backup_hourly_e8! : 0)
      if (
        Math.max(1_000_000_000, Math.ceil((hourly * q.duration_minutes) / 60)) >
        q.available_e8
      )
        return bad()
      const now = Date.now()
      if (!active(q, now) || row.requested_ms !== null) return bad()
      const result = await db
        .prepare(
          'UPDATE dev_credit_order SET agent_name=?,backups=?,requested_ms=? WHERE slot=1 AND quote=? AND requested_ms IS NULL'
        )
        .bind(input.agent_name, Number(input.backups), now, row.quote)
        .run()
      if (result.meta.changes !== 1) return bad()
      return json({ order_id: q.order_id, state: 'requested' }, 201)
    },
    async runner(action: string, input: Input) {
      if (action === 'quote') {
        const q = input as Quote
        if (!valid(q, p) || !active(q, Date.now())) return bad()
        const encoded = JSON.stringify(
          Object.fromEntries(fields.map((k) => [k, q[k]]))
        )
        await db.batch([
          db.prepare(devOrderSchema),
          db
            .prepare(
              'INSERT INTO dev_credit_order(slot,quote) VALUES (1,?) ON CONFLICT(slot) DO NOTHING'
            )
            .bind(encoded),
        ])
        const current = await read()
        return current?.row.quote === encoded ? receipt(q, current.row) : bad()
      }
      const current = await read()
      if (!current || input.order_id !== p.order_id) return bad()
      const { q, row } = current
      if (action === 'intent')
        return json({
          intent:
            row.requested_ms === null
              ? null
              : {
                  ...q,
                  agent_name: row.agent_name,
                  backups: row.backups === 1,
                  requested_ms: row.requested_ms,
                  state: state(row),
                },
        })
      if (
        action !== 'claim' ||
        Object.keys(input).length !== 2 ||
        input.quote_id !== q.quote_id ||
        row.requested_ms === null
      )
        return bad()
      if (row.claimed_ms !== null) return receipt(q, row)
      const now = Date.now()
      // The price is locked when the owner accepts. The runner arms expiry
      // and reserves current funds before acknowledging that accepted order.
      if (!active(q, row.requested_ms) || now < row.requested_ms) return bad()
      const result = await db
        .prepare(
          'UPDATE dev_credit_order SET claimed_ms=? WHERE slot=1 AND quote=? AND requested_ms=? AND claimed_ms IS NULL'
        )
        .bind(now, row.quote, row.requested_ms)
        .run()
      return result.meta.changes === 1
        ? receipt(q, { ...row, claimed_ms: now })
        : bad()
    },
  }
}
