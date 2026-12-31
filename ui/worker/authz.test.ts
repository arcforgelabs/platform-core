import { describe, expect, it } from 'vitest'
import {
  HttpError,
  allowed,
  authorize,
  mayRemove,
  type Permission,
  type Role,
} from './authz'
import type { AccountsDirectory } from './keycloak'

// The role matrix of the account model (design review, Part 2), row by row.
const table: Record<Permission, Record<Role, boolean>> = {
  'account.read': { owner: true, admin: true, member: true },
  'account.close': { owner: true, admin: false, member: false },
  'account.rename': { owner: true, admin: true, member: false },
  'members.read': { owner: true, admin: true, member: true },
  'members.invite': { owner: true, admin: true, member: false },
  'members.remove': { owner: true, admin: true, member: false },
  'admins.manage': { owner: true, admin: false, member: false },
  'owners.manage': { owner: true, admin: false, member: false },
  'boxes.read': { owner: true, admin: true, member: true },
  'boxes.users.manage': { owner: true, admin: true, member: false },
  'boxes.support.manage': { owner: true, admin: true, member: false },
  'support.account.manage': { owner: true, admin: false, member: false },
  'boxes.buy': { owner: true, admin: false, member: false },
  'boxes.remove': { owner: true, admin: false, member: false },
  'boxes.resize': { owner: true, admin: false, member: false },
  'local-gateways.manage': { owner: true, admin: false, member: false },
  'boxes.backups.manage': { owner: true, admin: true, member: false },
  'boxes.devices.manage': { owner: true, admin: true, member: false },
  'boxes.settings.manage': { owner: true, admin: true, member: false },
  'boxes.appearance.manage': { owner: true, admin: true, member: false },
  'support.tickets': { owner: true, admin: true, member: true },
  'boxes.tickets.manage': { owner: true, admin: true, member: false },
  'signin.manage': { owner: true, admin: false, member: false },
  'billing.manage': { owner: true, admin: false, member: false },
}

const UID = '154503e8-c46d-48e2-80f3-a6e05ee4278b'
const person = { email: 'a@b.example', name: 'a', uid: UID, orgs: [] }
const dir = (roles: Record<string, Role>) =>
  ({
    roleOf: async (account: string, uid: string) =>
      uid === UID ? (roles[account] ?? null) : null,
  }) as unknown as AccountsDirectory

describe('allowed', () => {
  for (const [permission, row] of Object.entries(table))
    for (const [role, ok] of Object.entries(row))
      it(`${role} ${ok ? 'may' : 'may not'} ${permission}`, () => {
        expect(allowed(role as Role, permission as Permission)).toBe(ok)
      })
})

describe('authorize', () => {
  it('returns the live role', async () => {
    expect(
      await authorize(
        dir({ c7k2mq: 'admin' }),
        person,
        'c7k2mq',
        'members.invite'
      )
    ).toBe('admin')
  })

  it('answers 404 to a person outside the account', async () => {
    await expect(
      authorize(dir({ c7k2mq: 'owner' }), person, 'c0test', 'account.read')
    ).rejects.toMatchObject({ status: 404 })
  })

  it('answers 404 to a sign-in with no user ID', async () => {
    await expect(
      authorize(
        dir({ c7k2mq: 'owner' }),
        { ...person, uid: '' },
        'c7k2mq',
        'account.read'
      )
    ).rejects.toBeInstanceOf(HttpError)
  })

  it('answers 403 to a member without the right', async () => {
    await expect(
      authorize(dir({ c7k2mq: 'admin' }), person, 'c7k2mq', 'admins.manage')
    ).rejects.toMatchObject({ status: 403 })
  })
})

describe('mayRemove', () => {
  it('lets an Admin remove a User only', () => {
    expect(mayRemove('admin', 'member')).toBe(true)
    expect(mayRemove('admin', 'admin')).toBe(false)
    expect(mayRemove('admin', 'owner')).toBe(false)
    expect(mayRemove('member', 'member')).toBe(false)
    expect(mayRemove('owner', 'owner')).toBe(true)
  })
})
