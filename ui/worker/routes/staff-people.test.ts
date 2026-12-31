import { describe, expect, it } from 'vitest'
import { handleApi, type Env } from '../index'
import { installation } from '../installation'
import type { AccountsDirectory, Role } from '../keycloak'

// Citadel people actions against an in-memory directory and audit table.
const STAFF = installation.staffAccount
const ADMIN = '11111111-1111-4111-8111-111111111111'
const SUPPORT = '22222222-2222-4222-8222-222222222222'
const NEWBIE = '44444444-4444-4444-8444-444444444444'
const PAT = '33333333-3333-4333-8333-333333333333'
const INVITE = '55555555-5555-4555-8555-555555555555'
const ORIGIN = 'https://console.example'

function world() {
  const roles: Record<string, Role> = {
    [ADMIN]: 'owner',
    [SUPPORT]: 'member',
    [NEWBIE]: 'member',
  }
  const support = new Set([SUPPORT])
  const calls: string[] = []
  const audit: unknown[][] = []
  const dir = {
    roleOf: async (account: string, uid: string) =>
      account === STAFF ? (roles[uid] ?? null) : null,
    inGroup: async (account: string, uid: string, path: string) =>
      account === STAFF && path === 'staff/support' && support.has(uid),
    members: async () =>
      Object.entries(roles).map(([uid, role]) => ({
        uid,
        role,
        name: uid.slice(0, 4),
        email: `${uid.slice(0, 4)}@arcforge.example`,
      })),
    groupMemberIds: async () => [...support],
    setInGroup: async (_a: string, uid: string, _p: string, on: boolean) => {
      calls.push(`group ${uid} ${on}`)
      if (on) support.add(uid)
      else support.delete(uid)
    },
    invite: async (a: string, email: string) => {
      calls.push(`invite ${a} ${email}`)
    },
    resendInvite: async (a: string, id: string) => {
      calls.push(`resend ${a} ${id}`)
    },
    setRole: async (a: string, uid: string, role: string) => {
      calls.push(`role ${a} ${uid} ${role}`)
    },
  } as unknown as AccountsDirectory
  const db = {
    prepare: () => {
      let args: unknown[] = []
      const s = {
        bind: (...v: unknown[]) => ((args = v), s),
        run: async () => (audit.push(args), {}),
      }
      return s
    },
  } as unknown as D1Database
  return { dir, db, calls, audit, support }
}

async function call(
  w: ReturnType<typeof world>,
  uid: string,
  method: string,
  path: string,
  body: unknown = method === 'GET' ? undefined : {},
  amr = ['pwd', 'hwk']
) {
  const env: Env = {
    ASSETS: {} as Fetcher,
    CLAWS: {} as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    STEP_UP_AUD: 'step-aud',
    CONSOLE_ORIGIN: ORIGIN,
    STAFF_ACCOUNT_ID: STAFF,
    CHECKOUT_DB: w.db,
  }
  const init: RequestInit = { method, headers: { origin: ORIGIN } }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { origin: ORIGIN, 'content-type': 'application/json' }
  }
  const res = await handleApi(new Request(`${ORIGIN}${path}`, init), env, {
    verify: async () => ({
      email: 'x@arcforge.example',
      name: 'x',
      uid,
      orgs: [],
      amr,
      authTime: Math.floor(Date.now() / 1000),
    }),
    directory: w.dir,
  })
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  }
}

describe('staff people actions', () => {
  it('lets Support invite and resend in a customer account, each audited as staff', async () => {
    const w = world()
    expect(
      (
        await call(w, SUPPORT, 'POST', '/api/staff/accounts/cqrs00/invites', {
          email: ' Pat@Quarry.example ',
        })
      ).status
    ).toBe(202)
    expect(
      (
        await call(
          w,
          SUPPORT,
          'POST',
          `/api/staff/accounts/cqrs00/invites/${INVITE}/resend`,
          {}
        )
      ).status
    ).toBe(202)
    expect(w.calls).toEqual([
      'invite cqrs00 pat@quarry.example',
      `resend cqrs00 ${INVITE}`,
    ])
    expect(w.audit.map((r) => [r[0], r[1], r[2], r[3]])).toEqual([
      ['cqrs00', SUPPORT, 'staff.member.invite', 'pat@quarry.example'],
      ['cqrs00', SUPPORT, 'staff.member.invite.resend', INVITE],
    ])
  })

  it('keeps the Arc Forge team out of Citadel, and outsiders out of everything', async () => {
    const w = world()
    expect(
      (
        await call(w, ADMIN, 'POST', `/api/staff/accounts/${STAFF}/invites`, {
          email: 'a@b.example',
        })
      ).status
    ).toBe(409)
    expect(
      (
        await call(w, PAT, 'POST', '/api/staff/accounts/cqrs00/invites', {
          email: 'a@b.example',
        })
      ).status
    ).toBe(404)
    expect(w.calls).toEqual([])
  })

  it('lets only a staff admin change a role, after the step-up', async () => {
    const w = world()
    const path = `/api/staff/high/accounts/cqrs00/members/${PAT}/role`
    expect(
      (await call(w, SUPPORT, 'PUT', path, { role: 'owner' })).status
    ).toBe(403)
    expect(
      (await call(w, ADMIN, 'PUT', path, { role: 'owner' }, ['pwd', 'otp']))
        .body.error
    ).toBe('step-up needed')
    expect((await call(w, ADMIN, 'PUT', path, { role: 'boss' })).status).toBe(
      400
    )
    expect((await call(w, ADMIN, 'PUT', path, { role: 'owner' })).status).toBe(
      200
    )
    expect(w.calls).toEqual([`role cqrs00 ${PAT} owner`])
    expect(w.audit[0].slice(0, 4)).toEqual([
      'cqrs00',
      ADMIN,
      'staff.role.set',
      `${PAT} owner`,
    ])
  })
})

describe('the Support group', () => {
  it('lists staff with their Support mark', async () => {
    const w = world()
    const { body } = await call(w, SUPPORT, 'GET', '/api/staff/support')
    expect(
      (body.staff as { uid: string; admin: boolean; support: boolean }[]).map(
        (p) => [p.uid, p.admin, p.support]
      )
    ).toEqual([
      [ADMIN, true, false],
      [SUPPORT, false, true],
      [NEWBIE, false, false],
    ])
  })

  it('lets a staff admin, after the step-up, add and take a roster member', async () => {
    const w = world()
    const path = `/api/staff/high/support/${NEWBIE}`
    expect((await call(w, SUPPORT, 'PUT', path)).status).toBe(403)
    expect((await call(w, ADMIN, 'PUT', path, undefined, ['pwd'])).status).toBe(
      403
    )
    expect(
      (await call(w, ADMIN, 'PUT', `/api/staff/high/support/${PAT}`)).status
    ).toBe(404)
    expect(
      (await call(w, ADMIN, 'PUT', `/api/staff/high/support/${ADMIN}`)).status
    ).toBe(409)
    expect((await call(w, ADMIN, 'PUT', path)).status).toBe(200)
    expect(w.support.has(NEWBIE)).toBe(true)
    expect((await call(w, ADMIN, 'DELETE', path)).status).toBe(200)
    expect(w.support.has(NEWBIE)).toBe(false)
    expect(w.audit.map((r) => r[2])).toEqual([
      'staff.support.add',
      'staff.support.remove',
    ])
  })
})
