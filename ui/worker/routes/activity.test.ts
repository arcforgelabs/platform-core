import { describe, expect, it } from 'vitest'
import { handleApi, type Env } from '../index'
import { installation } from '../installation'
import type { AccountsDirectory, Role } from '../keycloak'

// The customer's Activity list names Arc Forge staff as "Arc Forge support".
const STAFF = installation.staffAccount
const OWNER = '11111111-1111-4111-8111-111111111111'
const USER = '22222222-2222-4222-8222-222222222222'
const SAM = '33333333-3333-4333-8333-333333333333'
const GONE = '44444444-4444-4444-8444-444444444444'
const ADMIN = '55555555-5555-4555-8555-555555555555'
const ORIGIN = 'https://console.example'

const rows = [
  // A staff reply by a staff person who is also an Owner of this account.
  {
    actor_uid: OWNER,
    action: 'support.staff.reply',
    target: 's3pbcetykj',
    at: 6,
  },
  { actor_uid: SAM, action: 'staff.role.set', target: `${USER} admin`, at: 5 },
  { actor_uid: SAM, action: 'grant.set', target: 'team-server promo', at: 4 },
  { actor_uid: SAM, action: 'member.invite', target: 'a@acme.example', at: 3 },
  {
    actor_uid: OWNER,
    action: 'member.invite',
    target: 'b@acme.example',
    at: 2,
  },
  { actor_uid: GONE, action: 'signin.rule.set', target: 'none', at: 1 },
  { actor_uid: OWNER, action: 'box.block', target: `b4x9tz/${ADMIN}`, at: 0 },
]

async function call(uid: string, method = 'GET') {
  const seen: unknown[] = []
  const customer: Record<string, Role> = {
    [OWNER]: 'owner',
    [ADMIN]: 'admin',
    [USER]: 'member',
  }
  const dir = {
    roleOf: async (account: string, who: string) =>
      account === 'cqrs00' ? (customer[who] ?? null) : null,
    // The Admin is on box b4x9tz's no-access list.
    inGroup: async (_a: string, who: string, path: string) =>
      who === ADMIN && path === 'boxes/b4x9tz/blocked',
    members: async (account: string) =>
      account === STAFF
        ? [{ uid: SAM, name: 'Jordan Smith', email: 's@x', role: 'owner' }]
        : [
            { uid: OWNER, name: 'Pat Lee', email: 'p@x', role: 'owner' },
            { uid: USER, name: 'Jo Kim', email: 'j@x', role: 'member' },
          ],
  } as unknown as AccountsDirectory
  const db = {
    prepare: () => {
      const s = {
        bind: (...v: unknown[]) => (seen.push(v), s),
        all: async () => ({ results: rows }),
      }
      return s
    },
  } as unknown as D1Database
  const env: Env = {
    ASSETS: {} as Fetcher,
    CLAWS: {} as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: ORIGIN,
    STAFF_ACCOUNT_ID: STAFF,
    CHECKOUT_DB: db,
  }
  const res = await handleApi(
    new Request(`${ORIGIN}/api/accounts/cqrs00/activity`, {
      method,
      headers: { origin: ORIGIN },
    }),
    env,
    {
      verify: async () => ({ email: 'x@y.example', name: 'x', uid, orgs: [] }),
      directory: dir,
    }
  )
  return {
    status: res.status,
    body: (await res.json()) as { activity?: unknown[] },
    seen,
  }
}

describe('account activity', () => {
  it('shows staff changes as Arc Forge support with a first name', async () => {
    const { status, body, seen } = await call(OWNER)
    expect(status).toBe(200)
    expect(seen).toEqual([['cqrs00']])
    expect(body.activity).toEqual([
      {
        at: 6,
        action: 'support.reply',
        target: 's3pbcetykj',
        by: 'Arc Forge support',
        staff: true,
      },
      {
        at: 5,
        action: 'role.set',
        target: 'Jo Kim admin',
        by: 'Arc Forge support (Jordan)',
        staff: true,
      },
      {
        at: 4,
        action: 'grant.set',
        target: 'team-server promo',
        by: 'Arc Forge support (Jordan)',
        staff: true,
      },
      {
        at: 3,
        action: 'member.invite',
        target: 'a@acme.example',
        by: 'Arc Forge support (Jordan)',
        staff: true,
      },
      {
        at: 2,
        action: 'member.invite',
        target: 'b@acme.example',
        by: 'Pat Lee',
        staff: false,
      },
      {
        at: 1,
        action: 'signin.rule.set',
        target: 'none',
        by: 'A former member',
        staff: false,
      },
      {
        at: 0,
        action: 'box.block',
        target: `b4x9tz/${ADMIN}`,
        by: 'Pat Lee',
        staff: false,
      },
    ])
  })

  it('hides the rows about a box from an Admin blocked from it', async () => {
    const { status, body } = await call(ADMIN)
    expect(status).toBe(200)
    expect(body.activity).toHaveLength(6)
    expect(JSON.stringify(body.activity)).not.toContain('b4x9tz')
  })

  it('is for Owners and Admins only', async () => {
    expect((await call(USER)).status).toBe(403)
    expect((await call(GONE)).status).toBe(404)
  })
})
