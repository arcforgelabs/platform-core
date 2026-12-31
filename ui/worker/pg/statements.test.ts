// Every SQL statement the console sends (#1909) must parse and type-check
// on Postgres. The statements come from the source: each .prepare() with a
// plain string. PREPARE checks syntax, tables, columns and types without
// running anything. This also covers the code that only runs inside the
// bundled Worker (checkout.ts, credits.ts), which worker-pg cannot reach.
// Limit: PREPARE runs as the system role, and Postgres checks table rights
// and row-level security only when a statement runs. An account route that
// writes a table console_app may not write is caught by the worker-pg route
// tests (rls.test.ts holds the rights themselves), not here.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { beforeAll, expect, it } from 'vitest'
import { walletSchema } from '../billing/dev-wallet'
import { toPostgres } from '../db'
import { installation } from '../installation'
import { testPools, type TestPools } from './test-pool'

const root = path.join(import.meta.dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name)
    if (statSync(file).isDirectory()) return name === 'pg' ? [] : sources(file)
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [file] : []
  })
}

const identifiers = Object.entries(installation).map(([key, value]) => ({
  token: '${installation.' + key + '}',
  value,
}))

// The string literal right after ".prepare(", or null for a template with
// runtime expressions. Resolve only the validated build-time identifiers
// so Postgres still checks those queries in every installation.
function statements(text: string): { sql: string | null; at: number }[] {
  const out: { sql: string | null; at: number }[] = []
  const re = /\.prepare\(\s*/g
  for (let m; (m = re.exec(text));) {
    let i = re.lastIndex
    const q = text[i]
    if (q !== "'" && q !== '"' && q !== '`') continue
    let sql = ''
    let dynamic = false
    for (i++; i < text.length && text[i] !== q; i++) {
      if (text[i] === '\\') sql += text[++i]
      else if (q === '`' && text[i] === '$' && text[i + 1] === '{') {
        const fixed = identifiers.find(({ token }) => text.startsWith(token, i))
        if (!fixed) dynamic = true
        else {
          sql += fixed.value
          i += fixed.token.length - 1
        }
      } else sql += text[i]
    }
    out.push({ sql: dynamic ? null : sql, at: m.index })
  }
  return out
}

let pools: TestPools
beforeAll(async () => {
  pools = await testPools()
  // Include the dedicated dev order store in SQL preparation, test schema only.
  await pools.pg.exec(
    readFileSync(path.join(root, 'billing/dev-credit.sql'), 'utf8')
      .replace('TABLE dev_credit_order', 'TABLE console.dev_credit_order')
      .replaceAll('_ms INTEGER', '_ms BIGINT') +
      walletSchema
        .replace('EXISTS dev_wallet', 'EXISTS console.dev_wallet')
        .replace('stamp INTEGER', 'stamp BIGINT') +
      ';'
  )
}, 60000)

it('prepares every console statement on Postgres', async () => {
  const failures: string[] = []
  const dynamic: Record<string, number> = {}
  let checked = 0
  for (const file of sources(root)) {
    const text = readFileSync(file, 'utf8')
    const relativeFile = path.relative(root, file).split(path.sep).join('/')
    for (const { sql, at } of statements(text)) {
      const where = `${relativeFile}:${text.slice(0, at).split('\n').length}`
      if (sql === null) {
        dynamic[relativeFile] = (dynamic[relativeFile] ?? 0) + 1
        continue
      }
      checked++
      try {
        await pools.system.transaction(async (q) => {
          await q(
            "SELECT set_config('role', 'console_system', true), set_config('search_path', 'console', true)",
            []
          )
          await q(`PREPARE checked AS ${toPostgres(sql)}`, [])
          await q('DEALLOCATE checked', [])
        })
      } catch (e) {
        failures.push(`${where}: ${(e as Error).message}`)
      }
    }
  }
  expect(failures).toEqual([])
  expect(checked).toBeGreaterThan(100)
  // These statements are exercised by the feature suites in worker-pg.
  // Track them by file so a new dynamic statement requires an explicit review.
  expect(dynamic).toEqual({
    'agent-appearance.ts': 2,
    'chatwoot-delivery.ts': 1,
    'chatwoot-inbound.ts': 1,
    'chatwoot-recovery.ts': 2,
    'chatwoot-status.ts': 4,
    'chatwoot-sync.ts': 9,
    'routes/box-build-requests.ts': 4,
    'support-tickets.ts': 7,
  })
}, 60000)
