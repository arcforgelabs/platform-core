// The guard for #1909: only data.ts picks the database, and only db.ts
// knows D1's own type. Every other file asks for forAccount() or system(),
// so a new route cannot reach the database around row-level security.
// system() skips row-level security, so only the files below may call it.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const root = import.meta.dirname
const allowed = new Set(['data.ts', 'db.ts'])

// Runner, webhooks, staff pages, and the two person paths in index.ts that
// read only rows the code already narrowed (claimAdoptedOrders by the
// person's own id, withAppearances by the person's own boxes).
const systemCallers = new Set([
  'billing/credit-sandbox.ts', // Private operator and signed sandbox webhook only.
  'cancel-feedback.ts',
  'checkout.ts',
  'connector-api.ts',
  'credits.ts',
  'index.ts',
  'runner.ts',
  'routes/adoptions.ts',
  'routes/box-build-requests.ts', // Cross-account intake after Staff authorization.
  'routes/grants.ts',
  'routes/staff-accounts.ts',
  'routes/support-draft.ts', // Ticket and desk lookups after staff.tickets authorization.
  'routes/tickets.ts',
])

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name)
    if (statSync(file).isDirectory()) return name === 'pg' ? [] : sources(file)
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [file] : []
  })
}

// The code of a file without its comments; text in quotes stays.
export function code(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1
      out += text.slice(i, j + 1)
      i = j
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      const stop = end < 0 ? text.length : end + 2
      out += text.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop - 1
    } else out += c
  }
  return out
}

function find(pattern: RegExp, skip: (rel: string) => boolean) {
  const found: string[] = []
  for (const file of sources(root)) {
    const rel = path.relative(root, file).split(path.sep).join('/')
    if (skip(rel)) continue
    code(readFileSync(file, 'utf8'))
      .split('\n')
      .forEach((line, i) => {
        if (pattern.test(line)) found.push(`${rel}:${i + 1}`)
      })
  }
  return found
}

it('reads the database bindings only in data.ts and db.ts', () => {
  expect(
    find(
      /\b(CHECKOUT_DB|CONSOLE_PG\w*|D1Database|D1PreparedStatement|d1Data|pgData|pgDatabase|hyperdrivePool)\b/,
      (rel) => allowed.has(rel)
    )
  ).toEqual([])
})

it('calls system() only in runner, webhook and staff files', () => {
  expect(
    find(/\.system\(\)/, (rel) => allowed.has(rel) || systemCallers.has(rel))
  ).toEqual([])
})

it('strips comments but keeps text in quotes', () => {
  expect(code("f('https://x', env.CHECKOUT_DB) // CONSOLE_PG")).toBe(
    "f('https://x', env.CHECKOUT_DB) \n"
  )
  expect(code('a /* CHECKOUT_DB */ b')).not.toContain('CHECKOUT_DB')
})
