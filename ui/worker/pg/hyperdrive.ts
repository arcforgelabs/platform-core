// The production Pool for db.ts: postgres.js through a Hyperdrive binding.
// Hyperdrive keeps the connections to PlanetScale warm in Sydney, so a new
// client is cheap: each transaction opens one client with one connection and
// ends it, and no request leaves a connection open (or shares one with
// another request, which Workers does not allow).
import postgres from 'postgres'
import type { Pool, Query } from '../db'
import type { AdminPool } from './setup'

// BIGINT (20) and NUMERIC (1700) as JS numbers, as D1 returns them. Times
// are milliseconds and money is cents, so both stay well inside 2^53.
const numbers = {
  to: 20,
  from: [20, 1700],
  serialize: (v: number) => String(v),
  parse: (v: string) => Number(v),
}

type Tx = postgres.TransactionSql<Record<string, never>>

const asQuery =
  (tx: Tx): Query =>
  async (text, params) => {
    const rows = await tx.unsafe(
      text,
      params as postgres.ParameterOrJSON<never>[]
    )
    return {
      rows: [...rows] as Record<string, unknown>[],
      // D1 counts changed rows; a SELECT changes none.
      count: rows.command === 'SELECT' ? 0 : rows.count,
    }
  }

// One transaction on a new client. A connection that fails before the
// transaction starts (a failover, a dropped pooled connection) is tried
// once more: nothing ran yet, so that is safe. A failure after that is the
// caller's; nothing is sent twice.
export async function inTransaction<T>(
  connectionString: string,
  fn: (tx: Tx) => Promise<T>
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const sql = postgres(connectionString, {
      max: 1,
      connect_timeout: 10,
      // Hyperdrive caches type lookups; skip the extra round trip.
      fetch_types: false,
      types: { bigint: numbers },
    })
    let started = false
    try {
      return (await sql.begin((tx) => {
        started = true
        return fn(tx as unknown as Tx)
      })) as T
    } catch (e) {
      if (started || attempt > 0 || !connectionLost(e)) throw e
    } finally {
      await sql.end({ timeout: 5 })
    }
  }
}

// postgres.js's own codes for a connection that never opened or closed,
// and the socket errors under them.
const LOST = new Set([
  'CONNECT_TIMEOUT',
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECTION_DESTROYED',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ETIMEDOUT',
])
function connectionLost(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code
  return typeof code === 'string' && LOST.has(code)
}

export function hyperdrivePool(connectionString: string): Pool {
  return {
    transaction: (fn) =>
      inTransaction(connectionString, (tx) => fn(asQuery(tx))),
  }
}

// The set-up pool (pg/setup.ts) through CONSOLE_PG_ADMIN. exec runs a file
// of statements with the simple protocol.
export function hyperdriveAdmin(connectionString: string): AdminPool {
  return {
    transaction: (fn) =>
      inTransaction(connectionString, (tx) =>
        fn({
          query: asQuery(tx),
          exec: async (text) => {
            await tx.unsafe(text).simple()
          },
        })
      ),
  }
}
