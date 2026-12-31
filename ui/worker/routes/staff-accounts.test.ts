import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handleApi, type Env } from '../index'
import { installation } from '../installation'
import type { AccountsDirectory, Role } from '../keycloak'

// Citadel search and the account card, against a real D1 table, the box
// list and an in-memory directory. Staff only; both routes only read.
const STAFF = installation.staffAccount
const ADMIN = '11111111-1111-4111-8111-111111111111'
const SUPPORT = '22222222-2222-4222-8222-222222222222'
const CUSTOMER = '33333333-3333-4333-8333-333333333333'
const ORIGIN = 'https://console.example'

const records = [
  {
    name: 'cqrs00',
    account: 'cqrs00',
    label: 'Quarry',
    hostname: 'cqrs00.arcforge.space',
  },
  {
    name: 'b4x9tz',
    account: 'cqrs00',
    label: 'Sales',
    hostname: 'b4x9tz.arcforge.space',
    status: 'ready',
  },
  {
    name: 'bzzz00',
    account: 'czed00',
    label: 'Zed',
    hostname: 'bzzz00.arcforge.space',
  },
]
const accounts: Record<string, string> = { cqrs00: 'Quarry', czed00: 'Zed' }
const emails: Record<string, string[]> = { 'pat@quarry.example': ['cqrs00'] }

let mf: Miniflare
let db: D1Database

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'staff-d1',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { CHECKOUT_DB: 'staff' },
        },
      ],
    })
  )
  db = (await mf.getD1Database(
    'CHECKOUT_DB',
    'staff-d1'
  )) as unknown as D1Database
  for (const file of [
    '0001_checkout.sql',
    '0002_order_account.sql',
    '0003_account_audit.sql',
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
  await db.batch([
    db.prepare(
      "INSERT INTO checkout_orders (id, capability_hash, sku, price_id, created_at, origin, account_id, agent_name, paid_at) VALUES ('o1', 'h', 'team-server', 'p', 1, 'console', 'cqrs00', 'Rocky', 2)"
    ),
    db.prepare(
      "INSERT INTO checkout_orders (id, capability_hash, sku, price_id, created_at, origin, account_id) VALUES ('o2', 'h', 'team-server', 'p', 1, 'console', 'czed00')"
    ),
    db
      .prepare(
        "INSERT INTO account_audit (account_id, actor_uid, action, target, at) VALUES ('cqrs00', ?, 'member.invite', 'new@quarry.example', 5)"
      )
      .bind(CUSTOMER),
  ])
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})

async function call(uid: string, path: string, method = 'GET') {
  const touched: string[] = []
  const dir = {
    roleOf: async (account: string, who: string) =>
      account === STAFF
        ? (({ [ADMIN]: 'owner', [SUPPORT]: 'member' } as Record<string, Role>)[
            who
          ] ?? null)
        : null,
    inGroup: async (account: string, who: string, group: string) =>
      account === STAFF && who === SUPPORT && group === 'staff/support',
    account: async (id: string) =>
      accounts[id] ? { id, name: accounts[id] } : null,
    accountsNamed: async (text: string) =>
      Object.entries(accounts)
        .filter(([, n]) => n.toLowerCase().includes(text.toLowerCase()))
        .map(([id, name]) => ({ id, name })),
    accountsWithEmail: async (email: string) => ({
      accounts: (emails[email] ?? []).map((id) => ({ id, name: accounts[id] })),
      complete: true,
    }),
    members: async () => [
      {
        uid: CUSTOMER,
        email: 'pat@quarry.example',
        name: 'Pat',
        role: 'owner',
      },
    ],
    invitations: async () => [{ id: 'i1', email: 'new@quarry.example' }],
    // The support desk's page asks by a ticket's person ID.
    membershipsOf: async (who: string) =>
      who === CUSTOMER
        ? [
            { id: 'cqrs00', name: 'Quarry' },
            { id: 'czed00', name: 'Zed' },
          ]
        : [],
    // A read must not heal Owners or apply a sign-in rule.
    accountsOf: async () => {
      touched.push('accountsOf')
      return []
    },
  } as unknown as AccountsDirectory
  const env: Env = {
    ASSETS: {} as Fetcher,
    CLAWS: {
      get: async () => JSON.stringify(records),
    } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    STEP_UP_AUD: 'step-aud',
    CONSOLE_ORIGIN: ORIGIN,
    STAFF_ACCOUNT_ID: STAFF,
    CHECKOUT_DB: db,
  }
  const res = await handleApi(
    new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN } }),
    env,
    {
      verify: async () => ({
        email: 'x@arcforge.example',
        name: 'x',
        uid,
        orgs: [],
        amr: ['pwd'],
      }),
      directory: dir,
    }
  )
  expect(touched).toEqual([])
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  }
}

const found = async (uid: string, q: string) =>
  (await call(uid, `/api/staff/accounts?q=${encodeURIComponent(q)}`)).body
    .accounts

describe('staff account search', () => {
  it('finds an account by account ID, box ID, email or name', async () => {
    for (const who of [ADMIN, SUPPORT]) {
      expect(await found(who, 'cqrs00')).toEqual([
        { id: 'cqrs00', name: 'Quarry' },
      ])
      expect(await found(who, 'B4X9TZ')).toEqual([
        { id: 'cqrs00', name: 'Quarry' },
      ])
      expect(await found(who, 'bzzz00')).toEqual([
        { id: 'czed00', name: 'Zed' },
      ])
      expect(await found(who, 'Pat@Quarry.example')).toEqual([
        { id: 'cqrs00', name: 'Quarry' },
      ])
      expect(await found(who, 'zed')).toEqual([{ id: 'czed00', name: 'Zed' }])
      expect(await found(who, 'cnone0')).toEqual([])
    }
  })

  it('finds the accounts of one person by their ID, for the support desk', async () => {
    expect(await found(SUPPORT, CUSTOMER)).toEqual([
      { id: 'cqrs00', name: 'Quarry' },
      { id: 'czed00', name: 'Zed' },
    ])
    expect(await found(SUPPORT, CUSTOMER.toUpperCase())).toEqual([
      { id: 'cqrs00', name: 'Quarry' },
      { id: 'czed00', name: 'Zed' },
    ])
    expect(await found(SUPPORT, ADMIN)).toEqual([])
  })

  it('hides itself from anyone who is not staff, and takes only GET', async () => {
    expect((await call(CUSTOMER, '/api/staff/accounts?q=cqrs00')).status).toBe(
      404
    )
    expect((await call(CUSTOMER, '/api/staff/accounts/cqrs00')).status).toBe(
      404
    )
    expect(
      (await call(ADMIN, '/api/staff/accounts/cqrs00', 'DELETE')).status
    ).toBe(405)
    expect((await call(ADMIN, '/api/staff/accounts?q=c')).status).toBe(400)
  })
})

describe('staff account card', () => {
  it('shows members, invites, boxes, orders and activity of one account only', async () => {
    const { status, body } = await call(SUPPORT, '/api/staff/accounts/cqrs00')
    expect(status).toBe(200)
    expect(body.account).toEqual({ id: 'cqrs00', name: 'Quarry' })
    expect(body.members).toEqual([
      {
        uid: CUSTOMER,
        email: 'pat@quarry.example',
        name: 'Pat',
        role: 'owner',
      },
    ])
    expect(body.invitations).toEqual([
      { id: 'i1', email: 'new@quarry.example' },
    ])
    expect((body.boxes as { id: string }[]).map((b) => b.id)).toEqual([
      'cqrs00',
      'b4x9tz',
    ])
    expect(body.orders).toEqual([
      {
        id: 'o1',
        sku: 'team-server',
        agent_name: 'Rocky',
        origin: 'console',
        created_at: 1,
        paid_at: 2,
      },
    ])
    expect(body.activity).toEqual([
      {
        actor_uid: CUSTOMER,
        action: 'member.invite',
        target: 'new@quarry.example',
        at: 5,
      },
    ])
    expect((await call(SUPPORT, '/api/staff/accounts/cnone0')).status).toBe(404)
  })
})
