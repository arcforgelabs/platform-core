import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readAgentNames } from '../agent-appearance'
import { keepReport, readWanted } from '../connector/store'
import { d1Data } from '../db'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory, Role } from '../keycloak'

const OWNER = '11111111-1111-4111-8111-111111111111'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const USER = '33333333-3333-4333-8333-333333333333'
const ORIGIN = 'https://platform.example'

const records = [
  {
    name: 'cqrs00',
    account: 'cqrs00',
    label: 'Quarry',
    hostname: 'cqrs00.arcforge.space',
  },
]

let mf: Miniflare
let db: D1Database

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'appearance-d1',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { CHECKOUT_DB: 'appearance' },
        },
      ],
    })
  )
  db = (await mf.getD1Database(
    'CHECKOUT_DB',
    'appearance-d1'
  )) as unknown as D1Database
  for (const file of [
    '0003_account_audit.sql',
    '0014_agent_appearance.sql',
    '0017_agent_mascot.sql',
    '0022_box_connector.sql',
    '0023_agent_label.sql',
  ]) {
    const sql = readFileSync(`worker/migrations/${file}`, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    await db.batch(
      sql
        .split(';')
        .filter((s) => s.trim())
        .map((s) => db.prepare(s))
    )
  }
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})
let start: number
beforeEach(async () => {
  start = Date.now() - 60000
  await db.batch([
    db.prepare('DELETE FROM account_audit'),
    db.prepare('DELETE FROM agent_appearance'),
    db.prepare('DELETE FROM box_wanted_state'),
    db.prepare('DELETE FROM box_reported_state'),
    db
      .prepare(
        `INSERT INTO box_reported_state (box_id, applied_version, fields, results, status, reported_at) VALUES ('cqrs00',0,'{}','{}','{"openclaw":"1","connector":"1"}',?)`
      )
      .bind(Date.now() - 120000),
    db.prepare('DELETE FROM box_connectors'),
    db.prepare(
      "INSERT INTO box_connectors (client_id, box_id, created_at) VALUES ('quarry.access', 'cqrs00', 1)"
    ),
    db.prepare(
      "INSERT INTO agent_appearance (box_id, account_id, palette, style, mascot) VALUES ('cqrs00', 'cqrs00', 'blue', 'pixel', 'cat')"
    ),
  ])
})

const roles: Record<string, Role> = {
  [OWNER]: 'owner',
  [ADMIN]: 'admin',
  [USER]: 'member',
}
const dir = {
  roleOf: async (account: string, uid: string) =>
    account === 'cqrs00' ? (roles[uid] ?? null) : null,
  inGroup: async () => false,
  boxUsers: async () => [],
  groupMemberIds: async () => [],
  accountsOf: async (uid: string) =>
    roles[uid] ? [{ id: 'cqrs00', name: 'Quarry', role: roles[uid] }] : [],
} as unknown as AccountsDirectory

const env = (): Env =>
  ({
    ASSETS: {} as Fetcher,
    CLAWS: {
      get: async () => JSON.stringify(records),
    } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: ORIGIN,
    CONNECTOR_ACCESS_AUD: 'connector-aud',
    CHECKOUT_DB: db,
  }) as unknown as Env

const put = (
  uid: string,
  body: unknown,
  box = 'cqrs00',
  what: 'mascot' | 'label' = 'mascot'
) => {
  const text = JSON.stringify(body)
  return handleApi(
    new Request(`${ORIGIN}/api/claws/${box}/${what}`, {
      method: 'PUT',
      body: text,
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'content-length': String(text.length),
      },
    }),
    env(),
    {
      verify: async () => ({
        email: 'x@quarry.example',
        name: 'x',
        uid,
        orgs: ['cqrs00'],
      }),
      directory: dir,
    }
  )
}

const saved = async () =>
  (
    await db
      .prepare("SELECT mascot FROM agent_appearance WHERE box_id = 'cqrs00'")
      .first<{ mascot: string }>()
  )?.mascot

describe('PUT /api/claws/:box/mascot', () => {
  it('lets an Owner or Admin change the mascot, and logs it', async () => {
    const owner = await put(OWNER, { mascot: 'owl' })
    expect(owner.status).toBe(200)
    expect(await owner.json()).toEqual({ mascot: 'owl' })
    expect(await saved()).toBe('owl')

    expect((await put(ADMIN, { mascot: 'fox' })).status).toBe(200)
    expect(await saved()).toBe('fox')

    const rows = await db
      .prepare('SELECT action, target FROM account_audit ORDER BY at')
      .all<{ action: string; target: string }>()
    expect(rows.results).toEqual([
      { action: 'box.mascot', target: 'cqrs00/owl' },
      { action: 'box.mascot', target: 'cqrs00/fox' },
    ])
  })

  it('refuses a member and keeps the mascot', async () => {
    const res = await put(USER, { mascot: 'owl' })
    expect([403, 404]).toContain(res.status)
    expect(await saved()).toBe('cat')
  })

  it('refuses a name that is not one of the mascots', async () => {
    expect((await put(OWNER, { mascot: 'dragon' })).status).toBe(400)
    expect((await put(OWNER, { mascot: 'owl', extra: 1 })).status).toBe(400)
    expect(await saved()).toBe('cat')
  })

  it('does not find an agent that is not listed', async () => {
    expect((await put(OWNER, { mascot: 'owl' }, 'bzzz00')).status).toBe(404)
  })
})

const label = async () =>
  (
    await db
      .prepare("SELECT label FROM agent_appearance WHERE box_id = 'cqrs00'")
      .first<{ label: string | null }>()
  )?.label

const wanted = async () =>
  (await readWanted(d1Data(db).system(), 'cqrs00'))?.fields ?? {}

describe('PUT /api/claws/:box/label', () => {
  it('rejects an enrolled rename without a current sample', async () => {
    await db.prepare('DELETE FROM box_reported_state').run()
    expect(
      (await put(OWNER, { label: 'Test' }, 'cqrs00', 'label')).status
    ).toBe(409)
    expect(await readWanted(d1Data(db).system(), 'cqrs00')).toBeNull()
  })

  it('lets an Owner rename the agent, as written, and logs it', async () => {
    const res = await put(
      OWNER,
      { label: '  ÜberBot 3000 ✨ ' },
      'cqrs00',
      'label'
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      label: 'ÜberBot 3000 ✨',
      pending: true,
    })
    expect(await wanted()).toEqual({ 'agent.name': 'ÜberBot 3000 ✨' })
    expect(await label()).toBeNull()
    const rows = await db
      .prepare('SELECT action, target FROM account_audit')
      .all<{ action: string; target: string }>()
    expect(rows.results).toEqual([{ action: 'box.label', target: 'cqrs00' }])
  })

  it('goes back to the inventory name on null or blank', async () => {
    await put(OWNER, { label: 'Other' }, 'cqrs00', 'label')
    const res = await put(ADMIN, { label: '   ' }, 'cqrs00', 'label')
    expect(await res.json()).toEqual({ label: 'Quarry', pending: true })
    expect(await wanted()).toEqual({ 'agent.name': 'Quarry' })
    await put(OWNER, { label: 'Other' }, 'cqrs00', 'label')
    await put(OWNER, { label: null }, 'cqrs00', 'label')
    expect(await wanted()).toEqual({ 'agent.name': 'Quarry' })
  })

  it('keeps the active name until OpenClaw reports and follows a later rename on the Gateway', async () => {
    const data = d1Data(db).system()
    const show = async () =>
      (await readAgentNames(data, ['cqrs00'], true)).get('cqrs00')
    await db
      .prepare('UPDATE agent_appearance SET label = ? WHERE box_id = ?')
      .bind('Earlier label', 'cqrs00')
      .run()
    await put(OWNER, { label: 'Clawdia' }, 'cqrs00', 'label')
    expect(await show()).toEqual({
      label: 'Earlier label',
      nameUpdate: { target: 'Clawdia', state: 'pending' },
    })
    const report = {
      contract: 1,
      applied_version: 1,
      fields: { 'agent.name': 'Clawdia' },
      results: { 'agent.name': 'applied' },
      status: { openclaw: '2026.12.1', connector: '0.2.0' },
    } as const
    await keepReport(data, 'cqrs00', report, start + 1)
    expect(await show()).toEqual({ label: 'Clawdia' })
    await keepReport(
      data,
      'cqrs00',
      {
        ...report,
        fields: { 'agent.name': 'Barnacle' },
        results: { 'agent.name': 'kept' },
      },
      start + 2
    )
    expect(await show()).toEqual({ label: 'Barnacle' })
    expect(await wanted()).toEqual({ 'agent.name': 'Barnacle' })
    await keepReport(data, 'cqrs00', report, start + 3)
    expect(await show()).toEqual({ label: 'Barnacle' })

    const account = await handleApi(
      new Request(`${ORIGIN}/api/accounts/cqrs00/boxes`),
      env(),
      {
        verify: async () => ({
          email: 'owner@quarry.example',
          name: 'Owner',
          uid: OWNER,
          orgs: ['cqrs00'],
        }),
        directory: dir,
      }
    )
    expect(await account.json()).toMatchObject({
      boxes: [{ id: 'cqrs00', label: 'Barnacle' }],
    })

    await put(OWNER, { label: 'Tidepool' }, 'cqrs00', 'label')
    await keepReport(
      data,
      'cqrs00',
      {
        ...report,
        fields: { 'agent.name': 'Barnacle' },
        results: { 'agent.name': 'kept' },
      },
      start + 4
    )
    expect(await wanted()).toEqual({ 'agent.name': 'Tidepool' })
  })

  it('waits for a current report even if the old report already showed the requested name', async () => {
    const data = d1Data(db).system()
    await keepReport(
      data,
      'cqrs00',
      {
        contract: 1,
        applied_version: 0,
        fields: { 'agent.name': 'Barnacle' },
        results: {},
        status: { openclaw: '2026.12.1', connector: '0.2.0' },
      },
      start + 1
    )
    const res = await put(OWNER, { label: 'Barnacle' }, 'cqrs00', 'label')
    expect(await res.json()).toEqual({ label: 'Barnacle', pending: true })
    expect(await readAgentNames(data, ['cqrs00'], true)).toEqual(
      new Map([
        [
          'cqrs00',
          {
            label: 'Barnacle',
            nameUpdate: { target: 'Barnacle', state: 'pending' },
          },
        ],
      ])
    )
  })

  it('saves a Platform name even without an enrollment or appearance row', async () => {
    await db.batch([
      db.prepare('DELETE FROM box_connectors'),
      db.prepare('DELETE FROM agent_appearance'),
    ])
    const res = await put(OWNER, { label: 'Clawdia' }, 'cqrs00', 'label')
    expect(await res.json()).toEqual({
      label: 'Clawdia',
      pending: false,
      platformOnly: true,
    })
    expect(await label()).toBe('Clawdia')
    expect(await wanted()).toEqual({})
  })

  it('shows a newer observed name while waiting for the next requested name', async () => {
    const data = d1Data(db).system()
    const observed = {
      contract: 1,
      applied_version: 0,
      fields: { 'agent.name': 'Reef' },
      results: {},
      status: { openclaw: '2026.12.1', connector: '0.2.0' },
    } as const
    await keepReport(data, 'cqrs00', observed, start + 1)
    await put(OWNER, { label: 'Clawdia' }, 'cqrs00', 'label')
    await put(OWNER, { label: 'Barnacle' }, 'cqrs00', 'label')
    await keepReport(
      data,
      'cqrs00',
      {
        ...observed,
        applied_version: 1,
        fields: { 'agent.name': 'Clawdia' },
        results: { 'agent.name': 'applied' },
      },
      start + 2
    )
    expect(
      (await readAgentNames(data, ['cqrs00'], true)).get('cqrs00')
    ).toEqual({
      label: 'Clawdia',
      nameUpdate: { target: 'Barnacle', state: 'pending' },
    })
    const reef = {
      ...observed,
      applied_version: 1,
      fields: { 'agent.name': 'Reef' },
      results: { 'agent.name': 'kept' },
      status: { ...observed.status, observed_at: start + 4 },
    } as const
    await keepReport(data, 'cqrs00', reef, start + 5)
    await keepReport(
      data,
      'cqrs00',
      {
        ...reef,
        fields: { 'agent.name': 'Clawdia' },
        status: { ...reef.status, observed_at: start + 3 },
      },
      start + 6
    )
    expect(
      (await readAgentNames(data, ['cqrs00'], true)).get('cqrs00')
    ).toEqual({
      label: 'Reef',
      nameUpdate: { target: 'Barnacle', state: 'pending' },
    })
  })

  it('refuses a member, a long name, and control or invisible characters', async () => {
    expect([403, 404]).toContain(
      (await put(USER, { label: 'Mine' }, 'cqrs00', 'label')).status
    )
    expect(
      (await put(OWNER, { label: 'x'.repeat(61) }, 'cqrs00', 'label')).status
    ).toBe(400)
    expect(
      (await put(OWNER, { label: 'a\u0007b' }, 'cqrs00', 'label')).status
    ).toBe(400)
    // Invisible format characters: a zero-width space, a right-to-left mark.
    for (const label of ['\u200b', 'a\u202eb'])
      expect((await put(OWNER, { label }, 'cqrs00', 'label')).status).toBe(400)
    expect((await put(OWNER, {}, 'cqrs00', 'label')).status).toBe(400)
    expect(await label()).toBeNull()
  })
})
