import { describe, expect, it } from 'vitest'
import type { Identity } from './access'
import { handleApi, type Env } from './index'
import { installation } from './installation'
import type { AccountsDirectory, Role } from './keycloak'
import { authorizeStaff, needsStepUp, staffAllowed } from './staff'

// Citadel staff roles: a staff admin is an Owner of the Arc Forge account; a
// Support person is in its staff/support group. Big actions need the
// step-up path with a security key.
const STAFF = installation.staffAccount
const ME = '154503e8-c46d-48e2-80f3-a6e05ee4278b'
const ORIGIN = 'https://console.example'

function directory(role: Role | null, support = false) {
  const seen: string[] = []
  const dir = {
    roleOf: async (account: string) => {
      seen.push(account)
      return account === STAFF ? role : 'owner'
    },
    inGroup: async (account: string, _uid: string, path: string) =>
      account === STAFF && path === 'staff/support' && support,
  } as unknown as AccountsDirectory
  return { dir, seen }
}

const person = (stepUp = false): Identity => ({
  email: 'me@x.example',
  name: 'me',
  uid: ME,
  orgs: [],
  amr: ['pwd', 'hwk'],
  stepUp,
})

describe('staff roles', () => {
  it('gives Support the small actions only', () => {
    expect(staffAllowed('support', 'staff.read')).toBe(true)
    expect(staffAllowed('support', 'staff.invite')).toBe(true)
    expect(staffAllowed('support', 'staff.access.ask')).toBe(true)
    for (const big of [
      'staff.remove',
      'staff.accounts.create',
      'staff.accounts.rename',
      'staff.boxes.build',
      'staff.grants',
      'staff.grants.read',
      'staff.boxes.requests.create',
      'staff.roles',
      'staff.support.manage',
    ] as const)
      expect(staffAllowed('support', big)).toBe(false)
  })

  it('asks for the step-up on every action that makes, removes, waives or gives rights', () => {
    for (const big of [
      'staff.roles',
      'staff.remove',
      'staff.accounts.create',
      'staff.boxes.build',
      'staff.grants',
      'staff.support.manage',
    ] as const)
      expect(needsStepUp(big)).toBe(true)
    expect(needsStepUp('staff.accounts.rename')).toBe(false)
    expect(needsStepUp('staff.read')).toBe(false)
    expect(needsStepUp('staff.invite')).toBe(false)
    expect(needsStepUp('staff.boxes.requests.create')).toBe(false)
  })

  it('reads the role live from the Arc Forge account only', async () => {
    const owner = directory('owner')
    expect(await authorizeStaff(owner.dir, STAFF, person(), 'staff.read')).toBe(
      'admin'
    )
    expect(owner.seen).toEqual([STAFF])
    const support = directory('member', true)
    expect(
      await authorizeStaff(support.dir, STAFF, person(), 'staff.invite')
    ).toBe('support')
    // An Admin or a plain member of the Arc Forge account is not staff.
    for (const role of ['admin', 'member', null] as const)
      await expect(
        authorizeStaff(directory(role).dir, STAFF, person(), 'staff.read')
      ).rejects.toMatchObject({ status: 404 })
    // No staff account configured: nobody is staff.
    await expect(
      authorizeStaff(owner.dir, undefined, person(), 'staff.read')
    ).rejects.toMatchObject({ status: 404 })
  })

  it('refuses a big action without the step-up, and Support a big action', async () => {
    await expect(
      authorizeStaff(
        directory('owner').dir,
        STAFF,
        person(),
        'staff.boxes.build'
      )
    ).rejects.toMatchObject({ status: 403, message: 'step-up needed' })
    expect(
      await authorizeStaff(
        directory('owner').dir,
        STAFF,
        person(true),
        'staff.boxes.build'
      )
    ).toBe('admin')
    await expect(
      authorizeStaff(
        directory('member', true).dir,
        STAFF,
        person(true),
        'staff.boxes.build'
      )
    ).rejects.toMatchObject({ status: 403, message: 'forbidden' })
  })
})

describe('the step-up path', () => {
  const env = (STEP_UP_AUD?: string): Env => ({
    ASSETS: {} as Fetcher,
    CLAWS: {} as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    STEP_UP_AUD,
    CONSOLE_ORIGIN: ORIGIN,
    STAFF_ACCOUNT_ID: STAFF,
  })
  const ready = async (
    e: Env,
    amr: string[],
    to = '/staff',
    role: Role | null = 'owner',
    authTime: number | undefined = Math.floor(Date.now() / 1000),
    endpoint = 'ready'
  ) => {
    const audiences: string[] = []
    const res = await handleApi(
      new Request(
        `${ORIGIN}/api/staff/high/${endpoint}?to=${encodeURIComponent(to)}`
      ),
      e,
      {
        verify: async (_r, o) => {
          audiences.push(o.audience)
          return {
            email: 'me@x.example',
            name: 'me',
            uid: ME,
            orgs: [],
            amr,
            authTime,
          }
        },
        directory: directory(role).dir,
      }
    )
    return { res, audiences }
  }

  it('checks a protected session without redirects or effects', async () => {
    const now = Math.floor(Date.now() / 1000)
    const checked = await ready(
      env('step-aud'),
      ['hwk'],
      '/staff',
      'owner',
      now,
      'session'
    )
    expect(checked.audiences).toEqual(['step-aud'])
    expect(checked.res.status).toBe(200)
    expect(await checked.res.json()).toEqual({ ready: true })
    expect(checked.res.headers.get('location')).toBeNull()
    expect(checked.res.headers.get('cache-control')).toBe('no-store')
    for (const [amr, authTime] of [
      [['pwd'], now],
      [['hwk'], now - 17 * 60],
      [['hwk'], 0],
    ] as const) {
      const refused = await ready(
        env('step-aud'),
        [...amr],
        '/staff',
        'owner',
        authTime,
        'session'
      )
      expect(refused.res.status).toBe(403)
      expect(await refused.res.json()).toEqual({ error: 'step-up needed' })
      expect(refused.res.headers.get('location')).toBeNull()
    }
    expect(
      (
        await ready(
          env('step-aud'),
          ['hwk'],
          '/staff',
          'member',
          now,
          'session'
        )
      ).res.status
    ).toBe(404)
  })

  it('is closed when the step-up app is not configured', async () => {
    const { res, audiences } = await ready(env(), ['pwd', 'hwk'])
    expect(res.status).toBe(404)
    expect(audiences).toEqual([])
  })

  it('checks the step-up audience and sends the admin back to a console page', async () => {
    const { res, audiences } = await ready(env('step-aud'), ['pwd', 'hwk'])
    expect(audiences).toEqual(['step-aud'])
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/staff')
    for (const away of ['https://evil.example/', '//evil.example', 'staff'])
      expect(
        (await ready(env('step-aud'), ['pwd', 'hwk'], away)).res.headers.get(
          'location'
        )
      ).toBe('/staff')
  })

  it('refuses a step-up sign-in without a security key, and a non-admin', async () => {
    expect((await ready(env('step-aud'), ['pwd', 'otp'])).res.status).toBe(403)
    expect(
      (await ready(env('step-aud'), ['pwd', 'hwk'], '/staff', 'admin')).res
        .status
    ).toBe(404)
  })

  it('needs a Keycloak sign-in from the last 15 minutes', async () => {
    const now = Math.floor(Date.now() / 1000)
    for (const [authTime, status] of [
      [now - 14 * 60, 302],
      [now - 17 * 60, 403],
      [now + 10 * 60, 403],
      [0, 403],
    ] as const)
      expect(
        (
          await ready(
            env('step-aud'),
            ['pwd', 'hwk'],
            '/staff',
            'owner',
            authTime
          )
        ).res.status
      ).toBe(status)
  })

  it('never takes the step-up from the token, or from the console audience', async () => {
    // A token that claims a step-up but used no security key.
    const forged = await handleApi(
      new Request(`${ORIGIN}/api/staff/high/ready?to=/staff`),
      env('step-aud'),
      {
        verify: async () => ({ ...person(true), amr: ['pwd'] }),
        directory: directory('owner').dir,
      }
    )
    expect(forged.status).toBe(403)
    // Any other path checks the console audience.
    const audiences: string[] = []
    await handleApi(new Request(`${ORIGIN}/api/me`), env('step-aud'), {
      verify: async (_r, o) => {
        audiences.push(o.audience)
        return person(true)
      },
      directory: null,
    })
    expect(audiences).toEqual(['aud'])
  })
})

describe('GET /api/staff/ready', () => {
  const env = {
    ASSETS: {} as Fetcher,
    CLAWS: {} as KVNamespace,
    ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    CONSOLE_ORIGIN: ORIGIN,
    STAFF_ACCOUNT_ID: STAFF,
  } as Env
  const ready = async (role: Role | null, to: string) => {
    const audiences: string[] = []
    const res = await handleApi(
      new Request(`${ORIGIN}/api/staff/ready?to=${encodeURIComponent(to)}`),
      env,
      {
        verify: async (_r, o) => {
          audiences.push(o.audience)
          return person()
        },
        directory: directory(role).dir,
      }
    )
    return { res, audiences }
  }

  it('goes back to the staff page after the staff Access sign-in', async () => {
    const support = await ready('member', '/staff/tickets')
    expect(support.res.status).toBe(404)
    const owner = await ready('owner', '/staff/tickets')
    expect(owner.res.status).toBe(302)
    expect(owner.res.headers.get('location')).toBe('/staff/tickets')
    expect(owner.audiences).toEqual(['aud'])
    const away = await ready('owner', '//evil.example')
    expect(away.res.headers.get('location')).toBe('/staff')
  })
})
