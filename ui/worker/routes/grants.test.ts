import { describe, expect, it } from 'vitest'
import { handleApi, type Env } from '../index'
import { installation } from '../installation'
import type { AccountsDirectory, Role } from '../keycloak'

// The grant routes against an in-memory directory and table. Only an Owner
// of the staff account may read or change a grant; each change is audited.
const STAFF = installation.staffAccount
const CUSTOMER = 'c7k2mq'
const ME = '154503e8-c46d-48e2-80f3-a6e05ee4278b'
const ORIGIN = 'https://console.example'

function table() {
  const grants = new Map<string, Record<string, unknown>>()
  const audit: unknown[][] = []
  const db = {
    prepare(sql: string) {
      let args: unknown[] = []
      const statement = {
        bind(...values: unknown[]) {
          args = values
          return statement
        },
        async all() {
          return {
            results: [...grants.values()].filter(
              (g) => g.account_id === args[0]
            ),
          }
        },
        async run() {
          if (sql.startsWith('INSERT INTO account_audit')) audit.push(args)
          else if (sql.startsWith('DELETE'))
            grants.delete(args[0] + '/' + args[1])
          else
            grants.set(args[0] + '/' + args[1], {
              account_id: args[0],
              sku: args[1],
              promotion: args[2],
              granted_by: args[3],
            })
          return {}
        },
      }
      return statement
    },
  }
  return { db: db as unknown as D1Database, grants, audit }
}

async function call(
  role: Role | null,
  method: string,
  path: string,
  body?: unknown,
  t = table(),
  opts: { amr?: string[]; plain?: boolean; support?: boolean } = {}
) {
  const dir = {
    // Roles in the staff account only: a customer Owner is not staff.
    roleOf: async (account: string) => (account === STAFF ? role : 'owner'),
    inGroup: async (account: string, _uid: string, path: string) =>
      account === STAFF && path === 'staff/support' && !!opts.support,
  } as unknown as AccountsDirectory
  const env: Env = {
    ASSETS: {} as Fetcher,
    CLAWS: {} as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    STEP_UP_AUD: 'step-aud',
    CONSOLE_ORIGIN: ORIGIN,
    STAFF_ACCOUNT_ID: STAFF,
    CHECKOUT_DB: t.db,
    CHECKOUT_COUPONS: JSON.stringify({
      'arcforge-team-server': { coupon: 'co_1', products: ['team-server'] },
    }),
  }
  const init: RequestInit = { method, headers: { origin: ORIGIN } }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { origin: ORIGIN, 'content-type': 'application/json' }
  }
  const res = await handleApi(
    // A change goes through the step-up path (staff.ts).
    new Request(
      `${ORIGIN}/api/staff/${method === 'GET' || opts.plain ? '' : 'high/'}accounts/${path}`,
      init
    ),
    env,
    {
      verify: async () => ({
        email: 'me@x.example',
        name: 'me',
        uid: ME,
        orgs: [],
        amr: opts.amr ?? ['pwd', 'hwk'],
        authTime: Math.floor(Date.now() / 1000),
      }),
      directory: dir,
    }
  )
  return {
    status: res.status,
    body: (await res.json()) as { grants?: unknown[]; error?: string },
    ...t,
  }
}

const grant = { promotion: 'arcforge-team-server' }

describe('staff grants', () => {
  it('lets only a staff admin read a grant, and change one after the step-up', async () => {
    for (const [role, status, support] of [
      [null, 404, false],
      ['member', 404, false],
      ['admin', 404, false],
      ['member', 403, true],
    ] as const) {
      const opts = { support }
      expect(
        (
          await call(
            role,
            'GET',
            `${CUSTOMER}/grants`,
            undefined,
            table(),
            opts
          )
        ).status
      ).toBe(status)
      const put = await call(
        role,
        'PUT',
        `${CUSTOMER}/grants/team-server`,
        grant,
        table(),
        opts
      )
      expect(put.status).toBe(status)
      expect(put.grants.size).toBe(0)
    }
    const noKey = await call(
      'owner',
      'PUT',
      `${CUSTOMER}/grants/team-server`,
      grant,
      table(),
      { amr: ['pwd', 'otp'] }
    )
    expect(noKey.status).toBe(403)
    expect(noKey.body.error).toBe('step-up needed')
    expect(noKey.grants.size).toBe(0)
    const plain = await call(
      'owner',
      'PUT',
      `${CUSTOMER}/grants/team-server`,
      grant,
      table(),
      { plain: true }
    )
    expect(plain.status).toBe(405)
    expect(plain.grants.size).toBe(0)
  })

  it('sets, lists and removes a grant, with an audit row for each change', async () => {
    const t = table()
    const put = await call(
      'owner',
      'PUT',
      `${CUSTOMER}/grants/team-server`,
      grant,
      t
    )
    expect(put.status).toBe(200)
    const list = await call('owner', 'GET', `${CUSTOMER}/grants`, undefined, t)
    expect(list.body.grants).toEqual([
      {
        account_id: CUSTOMER,
        sku: 'team-server',
        promotion: 'arcforge-team-server',
        granted_by: ME,
      },
    ])
    expect(
      (
        await call(
          'owner',
          'DELETE',
          `${CUSTOMER}/grants/team-server`,
          undefined,
          t
        )
      ).status
    ).toBe(200)
    expect(t.grants.size).toBe(0)
    expect(t.audit.map((a) => [a[0], a[1], a[2], a[3]])).toEqual([
      [CUSTOMER, ME, 'grant.set', 'team-server arcforge-team-server'],
      [CUSTOMER, ME, 'grant.remove', 'team-server'],
    ])
  })

  it('refuses a promotion that has no coupon or does not cover the product', async () => {
    for (const [sku, body] of [
      ['team-server', { promotion: 'unknown-deal' }],
      ['personal', grant],
      ['team-server', { promotion: 'arcforge-team-server', percent_off: 100 }],
      ['team-server', {}],
    ] as const) {
      const res = await call('owner', 'PUT', `${CUSTOMER}/grants/${sku}`, body)
      expect(res.status).toBe(400)
      expect(res.grants.size).toBe(0)
    }
    expect(
      (await call('owner', 'PUT', 'not-an-id/grants/team-server', grant)).status
    ).toBe(404)
  })
})
