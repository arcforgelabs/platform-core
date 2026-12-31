import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { withAppearances } from './agent-appearance'
import type { Claw } from './claws'
import { consoleData } from './data'
import { handleApi, type Env } from './index'

let mf: Miniflare
let db: D1Database
beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'appearance',
          modules: true,
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { DB: 'appearance' },
        },
      ],
    })
  )
  db = (await mf.getD1Database('DB', 'appearance')) as unknown as D1Database
  const sql = [
    '0014_agent_appearance.sql',
    '0022_box_connector.sql',
    '0017_agent_mascot.sql',
    '0023_agent_label.sql',
  ]
    .map((f) => readFileSync('worker/migrations/' + f, 'utf8'))
    .join(';\n')
    .replace(/^--.*$/gm, '')
  await db.batch(
    sql
      .split(';')
      .filter((s) => s.trim())
      .map((s) => db.prepare(s))
  )
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})

// Primary boundary: authenticated API plus real D1. A render-time random
// choice, name hash, duplicate assignment or browser-only store fails here.
it('assigns distinct characters, retains them across reads, and keeps the pixel option off by default', async () => {
  const records = Array.from({ length: 50 }, (_, i) => ({
    name: 'agent-' + i,
    label: 'Agent ' + i,
    hostname: 'agent-' + i + '.example',
    emails: ['sam@example.com'],
  }))
  records.push({
    name: 'hidden',
    label: 'Hidden',
    hostname: 'hidden.example',
    emails: ['other@example.com'],
  })
  const env = {
    CHECKOUT_DB: db,
    CLAWS: { get: async () => JSON.stringify(records) },
  } as unknown as Env
  const get = async () => {
    const response = await handleApi(
      new Request('https://console.example/api/me/claws'),
      env,
      {
        verify: async () => ({
          email: 'sam@example.com',
          name: 'Sam',
          uid: 'test-person',
          orgs: [],
        }),
      }
    )
    expect(response.status).toBe(200)
    return ((await response.json()) as { claws: Claw[] }).claws
  }
  const first = await get()
  expect(first).toHaveLength(50)
  expect(first.every((c) => c.appearance?.style === 'lobster')).toBe(true)
  expect(new Set(first.map((c) => c.appearance?.palette)).size).toBe(49)
  expect(first.every((c) => /^[a-z]+$/.test(c.appearance?.palette ?? ''))).toBe(
    true
  )
  // 50 agents share the 20 mascots evenly: each is used 2 or 3 times.
  const uses = new Map<string, number>()
  for (const c of first)
    uses.set(
      c.appearance?.mascot ?? '',
      (uses.get(c.appearance?.mascot ?? '') ?? 0) + 1
    )
  expect(uses.size).toBe(20)
  expect([...uses.values()].every((n) => n === 2 || n === 3)).toBe(true)
  const saved = new Map(first.map((c) => [c.name, c.appearance]))
  records.reverse()
  records.find((c) => c.name === 'agent-0')!.label = 'Renamed'
  const again = await get()
  for (const claw of again)
    expect(claw.appearance).toEqual(saved.get(claw.name))
  expect(
    (
      await db
        .prepare('SELECT COUNT(*) AS n FROM agent_appearance')
        .first<{ n: number }>()
    )?.n
  ).toBe(50)
  // An agent saved before mascots existed gets one on its next listing.
  await db
    .prepare(
      "UPDATE agent_appearance SET mascot = NULL WHERE box_id = 'agent-1'"
    )
    .run()
  const filled = (await get()).find((c) => c.name === 'agent-1')?.appearance
  expect(filled?.mascot).toMatch(/^[a-z]+$/)
  expect(filled?.palette).toBe(saved.get('agent-1')?.palette)
  await db
    .prepare(
      "UPDATE agent_appearance SET style = 'pixel' WHERE box_id = 'agent-0'"
    )
    .run()
  expect(
    (await get()).find((c) => c.name === 'agent-0')?.appearance?.style
  ).toBe('pixel')
}, 30000)

// D1 binds at most 100 parameters to one query: a person on more boxes
// still gets every box's character.
it('gives characters to more than 100 boxes', async () => {
  const records = Array.from({ length: 150 }, (_, i) => ({
    name: 'many-' + i,
    label: 'Many ' + i,
    hostname: 'many-' + i + '.example',
    account: 'cmany0',
  }))
  const claws = records.map((r) => ({
    name: r.name,
    label: r.label,
    url: 'https://' + r.hostname,
  }))
  const scoped = consoleData({ CHECKOUT_DB: db })!.system()
  const first = await withAppearances(scoped, claws, records)
  expect(first.every((c) => c.appearance?.palette)).toBe(true)
  expect(await withAppearances(scoped, claws, records)).toEqual(first)
})
