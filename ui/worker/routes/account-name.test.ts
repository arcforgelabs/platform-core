import { describe, expect, it, vi } from 'vitest'
import { handleApi, type Env } from '../index'
import { installation } from '../installation'
import type { AccountsDirectory, Role } from '../keycloak'

const OWNER = '11111111-1111-4111-8111-111111111111'
const ADMIN = '22222222-2222-4222-8222-222222222222'
const USER = '33333333-3333-4333-8333-333333333333'
const ORIGIN = 'https://platform.example'
const roles: Record<string, Role> = {
  [OWNER]: 'owner',
  [ADMIN]: 'admin',
  [USER]: 'member',
}

const setup = (initialStaffRole: Role | null = null, support = false) => {
  let staffRole = initialStaffRole
  const logged: unknown[][] = []
  const audiences: string[] = []
  const db = {
    prepare: () => ({
      bind: (...args: unknown[]) => ({
        run: async () => {
          logged.push(args)
        },
      }),
    }),
  }
  const renameAccount = vi.fn(async () => {})
  const dir = {
    roleOf: async (account: string, uid: string) =>
      account === installation.staffAccount
        ? staffRole
        : account === 'c7k2mq'
          ? (roles[uid] ?? null)
          : null,
    inGroup: async () => support,
    accountsOf: async (uid: string) =>
      roles[uid] ? [{ id: 'c7k2mq', name: 'Eve', role: roles[uid] }] : [],
    renameAccount,
  } as unknown as AccountsDirectory
  const put = (
    uid: string,
    body: unknown,
    path = '/api/accounts/c7k2mq/name',
    origin = ORIGIN
  ) => {
    const text = JSON.stringify(body)
    return handleApi(
      new Request(`${ORIGIN}${path}`, {
        method: 'PUT',
        body: text,
        headers: {
          origin,
          'content-type': 'application/json',
          'content-length': String(text.length),
        },
      }),
      {
        ASSETS: {} as Fetcher,
        CLAWS: { get: async () => '[]' } as unknown as KVNamespace,
        ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
        ACCESS_AUD: 'aud',
        STEP_UP_AUD: 'high-aud',
        CONSOLE_ORIGIN: ORIGIN,
        STAFF_ACCOUNT_ID: installation.staffAccount,
        CHECKOUT_DB: db,
      } as unknown as Env,
      {
        verify: async (_request, options) => {
          audiences.push(options.audience)
          return {
            email: 'x@example.test',
            name: 'x',
            uid,
            orgs: ['c7k2mq'],
            amr: ['hwk'],
            authTime: Math.floor(Date.now() / 1000),
          }
        },
        directory: dir,
      }
    )
  }
  return {
    put,
    renameAccount,
    logged,
    audiences,
    setStaffRole: (role: Role | null) => {
      staffRole = role
    },
  }
}

describe('PUT /api/accounts/:id/name', () => {
  it('rejects a stale name before writing', async () => {
    const { put, renameAccount } = setup()
    expect(
      (await put(OWNER, { name: 'New', expectedName: 'Old' })).status
    ).toBe(409)
    expect(renameAccount).not.toHaveBeenCalled()
  })
  it('lets the Owner or an Admin rename the organisation', async () => {
    const { put, renameAccount } = setup()
    const res = await put(OWNER, { name: '  Bright   Fieldworks ' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      id: 'c7k2mq',
      name: 'Bright Fieldworks',
    })
    expect((await put(ADMIN, { name: 'Acme Builders' })).status).toBe(200)
    expect(renameAccount.mock.calls).toEqual([
      ['c7k2mq', 'Bright Fieldworks'],
      ['c7k2mq', 'Acme Builders'],
    ])
  })

  it('refuses a User, a bad name, and a person outside the organisation', async () => {
    const { put, renameAccount } = setup()
    expect([403, 404]).toContain((await put(USER, { name: 'Mine' })).status)
    expect((await put(OWNER, { name: '' })).status).toBe(400)
    expect((await put(OWNER, { name: 'x'.repeat(61) })).status).toBe(400)
    expect((await put(OWNER, { name: 'A', extra: 1 })).status).toBe(400)
    expect((await put(OWNER, { name: 'Acme (c9zzzz)' })).status).toBe(400)
    expect([403, 404]).toContain(
      (await put(OWNER, { name: 'Other' }, '/api/accounts/c9zzzz/name')).status
    )
    expect(renameAccount).not.toHaveBeenCalled()
  })

  it('keeps the staff rename for staff', async () => {
    const { put, renameAccount } = setup()
    expect([403, 404]).toContain(
      (
        await put(
          OWNER,
          { name: 'Bright Fieldworks' },
          '/api/staff/accounts/c7k2mq/name'
        )
      ).status
    )
    expect(renameAccount).not.toHaveBeenCalled()
  })
})

describe('Staff display-name rename', () => {
  const path = '/api/staff/accounts/c7k2mq/name'
  it('uses the ordinary audience, checks Staff admin live and audits the actor', async () => {
    const { put, renameAccount, logged, audiences, setStaffRole } =
      setup('owner')
    expect((await put(USER, { name: 'New business' }, path)).status).toBe(200)
    expect(audiences).toEqual(['aud'])
    expect(renameAccount.mock.calls).toEqual([['c7k2mq', 'New business']])
    expect(logged).toEqual([
      [
        'c7k2mq',
        USER,
        'staff.account.rename',
        'New business',
        expect.any(Number),
      ],
    ])
    setStaffRole(null)
    expect((await put(USER, { name: 'Stale rights' }, path)).status).toBe(404)
    expect(renameAccount).toHaveBeenCalledTimes(1)
  })

  it('refuses Support, outsiders, cross-site writes and ownership/alias fields', async () => {
    for (const [role, support] of [
      ['member', true],
      [null, false],
    ] as const) {
      const { put, renameAccount } = setup(role, support)
      expect([403, 404]).toContain(
        (await put(USER, { name: 'No' }, path)).status
      )
      expect(renameAccount).not.toHaveBeenCalled()
    }
    const { put, renameAccount, logged } = setup('owner')
    expect(
      (await put(USER, { name: 'No' }, path, 'https://other.example')).status
    ).toBe(403)
    for (const body of [
      { name: '' },
      { name: 'Acme', alias: 'c9zzzz' },
      { name: 'Acme', owner: USER },
    ])
      expect((await put(USER, body, path)).status).toBe(400)
    // The old high path is gone; no duplicate rename endpoint remains.
    expect(
      (await put(USER, { name: 'No' }, '/api/staff/high/accounts/c7k2mq/name'))
        .status
    ).toBe(404)
    expect(renameAccount).not.toHaveBeenCalled()
    expect(logged).toEqual([])
  })
})
