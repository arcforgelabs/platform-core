import type { ConsoleDb } from '../db'
import type { UsageMeter } from './usage-contract'

// #2380 shared prepaid metric (verify_prepaid.py and key_day.py).
// The contract prices money. Quantities come from the corresponding source
// receipt, never by dividing the debit by a guessed price.
type Service = 'compute' | 'storage' | 'ai' | 'access'
const serviceFor = {
  vultr_hour: 'compute',
  r2_gb_month: 'storage',
  r2_class_a: 'storage',
  r2_class_b: 'storage',
  tokens: 'ai',
  access_seat: 'access',
} as const
type Receipt = {
  contract: string
  event: {
    transaction_id: string
    customer_id: string
    event_type: 'shared_aud_usage'
    timestamp: string
    properties: { service: Service; amount_aud_1e8: string }
  }
  pending: boolean
} & (
  | { meter: keyof typeof serviceFor; quantity: number }
  | { meter?: undefined; quantity?: undefined }
)
export type UsageReader = (scope: {
  account: string
  customer: string
  contract: string
  start: string
  end: string
}) => Promise<Receipt[]>

function checked(n: number) {
  if (!Number.isSafeInteger(n)) throw Error('Invalid usage amount')
  return n
}
export async function contractUsage(
  db: ConsoleDb,
  account: string,
  now: number,
  range: string,
  read: UsageReader
) {
  const payer = await db
    .prepare(
      'SELECT metronome_customer_id, metronome_contract_id FROM credit_accounts WHERE account_id = ?'
    )
    .bind(account)
    .first<{ metronome_customer_id: string; metronome_contract_id: string }>()
  if (!payer?.metronome_contract_id || !payer.metronome_customer_id)
    throw Error('No contract')
  const { metronome_customer_id: customer, metronome_contract_id: contract } =
    payer
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  const end = iso(now),
    start =
      range === 'all' ? '0001-01-01' : iso(now - (Number(range) - 1) * 86400000)
  const receipts = await read({ account, customer, contract, start, end })
  type Line = { amount: number; quantity: number }
  type Meter = keyof typeof serviceFor
  type Day = {
    measured: Map<Meter, Line>
    sums: Partial<Record<Service, number>>
    incomplete: Set<Service>
    pending: boolean
  }
  const grouped = new Map<string, Day>()
  const seen = new Set<string>()
  for (const row of receipts) {
    const { event, meter, quantity, pending } = row
    const { service, amount_aud_1e8: value } = event.properties
    const date = iso(Date.parse(event.timestamp))
    if (
      row.contract !== contract ||
      event.customer_id !== customer ||
      event.event_type !== 'shared_aud_usage' ||
      typeof event.transaction_id !== 'string' ||
      !event.transaction_id ||
      !event.timestamp.endsWith('Z') ||
      seen.has(event.transaction_id) ||
      date < start ||
      date > end ||
      !(Object.values(serviceFor) as Service[]).includes(service) ||
      typeof value !== 'string' ||
      !/^\d{1,16}$/.test(value) ||
      typeof pending !== 'boolean' ||
      (meter === undefined
        ? quantity !== undefined
        : !Object.hasOwn(serviceFor, meter) ||
          serviceFor[meter] !== service ||
          !Number.isFinite(quantity) ||
          quantity < 0 ||
          (meter !== 'r2_gb_month' && !Number.isSafeInteger(quantity)))
    )
      throw Error('Invalid usage receipt')
    seen.add(event.transaction_id)
    const day: Day = grouped.get(date) ?? {
      measured: new Map(),
      sums: {},
      incomplete: new Set(),
      pending: false,
    }
    grouped.set(date, day)
    day.sums[service] = checked((day.sums[service] ?? 0) + Number(value))
    day.pending ||= pending
    if (meter === undefined) {
      day.incomplete.add(service)
      continue
    }
    const entry = day.measured.get(meter) ?? { amount: 0, quantity: 0 }
    entry.amount = checked(entry.amount + Number(value))
    entry.quantity += quantity
    if (meter !== 'r2_gb_month') checked(entry.quantity)
    day.measured.set(meter, entry)
  }
  const dates = [...grouped.keys()].sort().slice(-365)
  const days = dates.map((date) => {
    const day = grouped.get(date)!
    const meters: UsageMeter[] = []
    const { sums, pending, measured, incomplete } = day
    // Never present a partial set of receipts as a full day's usage.
    for (const [meter, line] of measured) {
      if (meter !== 'tokens' && !incomplete.has(serviceFor[meter]))
        meters.push({
          meter,
          quantity: line.quantity,
          cost: line.amount / 1_000_000,
        })
    }
    const minor = (key: Service) =>
      sums[key] === undefined ? null : sums[key] / 1_000_000
    return {
      date,
      computersMinor: minor('compute'),
      tokensMinor: minor('ai'),
      backupsMinor: minor('storage'),
      accessMinor: minor('access'),
      tokenUnits: incomplete.has('ai')
        ? null
        : (measured.get('tokens')?.quantity ?? null),
      meters,
      pending,
    }
  })
  return {
    version: 1,
    accountId: account,
    currency: 'AUD',
    timeZone: 'UTC',
    through: now,
    nextCursor: grouped.size > 365 ? dates[0] : null,
    days,
  }
}
