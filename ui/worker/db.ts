// The console's one door to its database (#1909).
//
// Today the console uses Cloudflare D1. The move is to PlanetScale Postgres,
// where row-level security (worker/pg/schema.ts) keeps accounts apart. This
// file gives both the same small shape, the part of D1 the console uses:
// prepare(sql).bind(...).first() / .all() / .run(), and batch([...]).
//
// pgDatabase() runs every statement in its own transaction (a batch in one
// transaction) and first sets who is asking, in one round trip:
//   app scope:    role console_app, and the account and its boxes. RLS then
//                 shows only those rows, even when a query forgets its
//                 "WHERE account_id = ?". Login: console_app_login_a or _b.
//   system scope: role console_system (runner, webhooks, staff). Login:
//                 console_system_login_a or _b, a separate Hyperdrive config.
// The settings are transaction-local, so Hyperdrive's shared connections
// never carry one request's account into another.

export type Row = Record<string, unknown>

export type RunResult = { success: true; meta: { changes: number } }
export type AllResult<T> = RunResult & { results: T[] }

export interface Statement {
  bind(...values: unknown[]): Statement
  first<T = Row>(column?: string): Promise<T | null>
  all<T = Row>(): Promise<AllResult<T>>
  run(): Promise<RunResult>
}

export interface ConsoleDb {
  prepare(sql: string): Statement
  batch<T = Row>(statements: Statement[]): Promise<AllResult<T>[]>
}

// One query inside an open transaction.
export type Query = (
  text: string,
  params: unknown[]
) => Promise<{ rows: Row[]; count: number }>

// A Postgres connection that can run a function in one transaction. The
// implementation parses BIGINT and NUMERIC to numbers, as D1 returns them,
// and counts changed rows (0 for a SELECT, as D1 does).
export interface Pool {
  transaction<T>(fn: (query: Query) => Promise<T>): Promise<T>
}

export type Scope =
  | { role: 'system' }
  | { role: 'app'; account: string; boxes: readonly string[] }

const ACCOUNT = /^[a-z0-9]{6}$/
const BOX = /^[a-z0-9]{6}$/

// SQLite "?" and "?N" placeholders to Postgres "$N". Text in quotes and
// comments (-- and /* */) is left as it is.
export function toPostgres(sql: string): string {
  let out = ''
  let next = 0
  let numbered: boolean | null = null
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]
    if (c === "'" || c === '"') {
      const end = sql.indexOf(c, i + 1)
      if (end < 0) throw new Error('unclosed quote in SQL')
      out += sql.slice(i, end + 1)
      i = end
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      if (end < 0) throw new Error('unclosed comment in SQL')
      out += sql.slice(i, end + 2)
      i = end + 1
    } else if (c === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i)
      const stop = end < 0 ? sql.length : end
      out += sql.slice(i, stop)
      i = stop - 1
    } else if (c === '?') {
      const digits = /^\d+/.exec(sql.slice(i + 1))?.[0]
      const isNumbered = digits !== undefined
      if (numbered !== null && numbered !== isNumbered)
        throw new Error('SQL mixes "?" and "?N" placeholders')
      numbered = isNumbered
      out += `$${isNumbered ? digits : ++next}`
      if (digits) i += digits.length
    } else out += c
  }
  return out
}

const ROLE = { app: 'console_app', system: 'console_system' } as const

// set_config(..., true) is SET LOCAL: it ends with the transaction.
// pg_temp is named last, so a temporary table can never hide a console
// table on a pooled connection (the system scope may make temporary
// tables for the restore test, pg/setup.ts).
export async function enter(query: Query, scope: Scope) {
  await query(
    `SELECT set_config('role', $1, true), set_config('search_path', 'console, pg_temp', true),
            set_config('app.account_id', $2, true), set_config('app.box_ids', $3, true)`,
    scope.role === 'app'
      ? [ROLE.app, scope.account, scope.boxes.join(',')]
      : [ROLE.system, '', '']
  )
}

class PgStatement implements Statement {
  constructor(
    readonly db: PgDatabase,
    readonly sql: string,
    readonly params: unknown[] = []
  ) {}

  bind(...values: unknown[]): Statement {
    return new PgStatement(this.db, this.sql, values)
  }

  async first<T = Row>(column?: string): Promise<T | null> {
    const [row] = (await this.all<Row>()).results
    if (!row) return null
    return (column === undefined ? row : (row[column] ?? null)) as T
  }

  async all<T = Row>(): Promise<AllResult<T>> {
    const [result] = await this.db.batch([this])
    return result as AllResult<T>
  }

  async run(): Promise<RunResult> {
    const { success, meta } = await this.all()
    return { success, meta }
  }
}

class PgDatabase implements ConsoleDb {
  constructor(
    private readonly pool: Pool,
    private readonly scope: Scope
  ) {}

  prepare(sql: string): Statement {
    return new PgStatement(this, toPostgres(sql))
  }

  batch<T = Row>(statements: Statement[]): Promise<AllResult<T>[]> {
    // A statement prepared on another scope would run under this one.
    for (const s of statements)
      if (!(s instanceof PgStatement) || s.db !== this)
        throw new Error('batch takes statements from this database only')
    return this.pool.transaction(async (query) => {
      await enter(query, this.scope)
      const results: AllResult<Row>[] = []
      for (const s of statements as PgStatement[]) {
        const { rows, count } = await query(s.sql, s.params.map(param))
        results.push({ success: true, meta: { changes: count }, results: rows })
      }
      return results as AllResult<T>[]
    })
  }
}

// D1 binds undefined as an error; Postgres would send NULL. Keep D1's rule so
// a missing value fails loudly on both.
function param(value: unknown) {
  if (value === undefined) throw new Error('SQL parameter is undefined')
  return value
}

export function pgDatabase(pool: Pool, scope: Scope): ConsoleDb {
  if (scope.role === 'app') {
    if (!ACCOUNT.test(scope.account)) throw new Error('bad account id')
    for (const box of scope.boxes)
      if (!BOX.test(box)) throw new Error('bad box id')
  }
  return new PgDatabase(pool, scope)
}

// The write freeze of the cutover (docs/plans/planetscale-postgres.md): the
// console still reads, and every statement that would change a row is
// refused before it runs. index.ts answers 503 with Retry-After, so a page
// says saving is paused and Stripe sends a webhook again later.
export class WritesPaused extends Error {
  constructor() {
    super('Saving is paused for a few minutes.')
  }
}

// A statement that only reads: SELECT, or WITH ... SELECT with no write.
export function readsOnly(sql: string): boolean {
  const text = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ').trim()
  if (/^(SELECT|PRAGMA|EXPLAIN)\b/i.test(text)) return true
  return (
    /^WITH\b/i.test(text) &&
    !/\b(INSERT|UPDATE|DELETE|REPLACE|UPSERT|MERGE)\b/i.test(text)
  )
}

function frozenDb(db: ConsoleDb): ConsoleDb {
  return {
    prepare(sql) {
      if (!readsOnly(sql)) throw new WritesPaused()
      return db.prepare(sql)
    },
    batch: (statements) => db.batch(statements),
  }
}

export function frozenData(data: ConsoleData): ConsoleData {
  return {
    system: () => frozenDb(data.system()),
    forAccount: async (account) => frozenDb(await data.forAccount(account)),
  }
}

// What a route asks for: the rows of one account (after it has authorised
// the person for that account), or every row (the runner, webhooks, staff).
// On D1 both are the same database; on Postgres row-level security holds
// the account to its own rows.
export interface ConsoleData {
  system(): ConsoleDb
  forAccount(account: string): Promise<ConsoleDb>
}

export function d1Data(db: D1Database): ConsoleData {
  const shaped = db as unknown as ConsoleDb
  return {
    system: () => shaped,
    forAccount: async (account) => {
      if (!ACCOUNT.test(account)) throw new Error('bad account id')
      return shaped
    },
  }
}

// One pool per scope (console_app_login_*, console_system_login_*). boxesOf
// gives the account's boxes from the box list (KV "claws").
export function pgData(
  pools: { app: Pool; system: Pool },
  boxesOf: (account: string) => Promise<string[]>
): ConsoleData {
  // One system handle, so statements from system() calls batch together.
  const system = pgDatabase(pools.system, { role: 'system' })
  return {
    system: () => system,
    forAccount: async (account) =>
      pgDatabase(pools.app, {
        role: 'app',
        account,
        boxes: (await boxesOf(account)).filter((b) => BOX.test(b)),
      }),
  }
}
