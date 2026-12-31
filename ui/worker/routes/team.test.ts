import { describe, expect, it } from 'vitest'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory, Role } from '../keycloak'
import { migratedD1 } from '../pg/d1-migrated'

// The team routes against an in-memory directory. Each test names the
// caller's live role; the directory, not the token, decides it.
const ACC = 'c7k2mq'
const ME = '154503e8-c46d-48e2-80f3-a6e05ee4278b'
const ADMIN = '254503e8-c46d-48e2-80f3-a6e05ee4278b'
const USER = '354503e8-c46d-48e2-80f3-a6e05ee4278b'
const INVITE = '454503e8-c46d-48e2-80f3-a6e05ee4278b'
const ORIGIN = 'https://console.example'

function fake(myRole: Role | null) {
  const roles = new Map<string, Role>([
    [ADMIN, 'admin'],
    [USER, 'member'],
  ])
  if (myRole) roles.set(ME, myRole)
  const calls: string[] = []
  const dir = {
    roleOf: async (_: string, uid: string) => roles.get(uid) ?? null,
    members: async () =>
      [...roles].map(([uid, role]) => ({
        uid,
        email: `${role}@acme.example`,
        name: role,
        role,
      })),
    invitations: async () => [
      { id: INVITE, email: 'new@acme.example', sentAt: 1 },
    ],
    groupMemberIds: async () => [],
    boxUsers: async (_: string, box: string) =>
      box === 'b7k2mq' ? [{ uid: USER, email: 'u', level: 'operate' }] : [],
    invite: async (_: string, email: string) =>
      void calls.push(`invite ${email}`),
    cancelInvite: async (_: string, id: string) =>
      void calls.push(`cancel ${id}`),
    resendInvite: async (_: string, id: string) =>
      void calls.push(`resend ${id}`),
    setRole: async (_: string, uid: string, role: Role) =>
      void calls.push(`role ${uid} ${role}`),
    removeMember: async (_: string, uid: string) =>
      void calls.push(`remove ${uid}`),
    signinRule: async () => 'second-step',
    setSigninRule: async (_: string, rule: string) =>
      void calls.push(`rule ${rule}`),
  } as unknown as AccountsDirectory
  return { dir, calls }
}

const env: Env = {
  ASSETS: {} as Fetcher,
  CLAWS: {
    get: async () =>
      JSON.stringify([
        {
          name: 'b7k2mq',
          label: 'Sales',
          hostname: 'x.arcforge.space',
          account: ACC,
        },
        {
          name: 'b8k2mq',
          label: 'Other',
          hostname: 'x.arcforge.space',
          account: 'c9k2mq',
        },
      ]),
  } as unknown as KVNamespace,
  ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
  ACCESS_AUD: 'aud',
  CONSOLE_ORIGIN: ORIGIN,
}
const verify = async () => ({
  email: 'me@acme.example',
  name: 'me',
  uid: ME,
  orgs: [ACC],
})

async function call(
  role: Role | null,
  method: string,
  path: string,
  body?: unknown,
  extra: Partial<Env> = {}
) {
  const { dir, calls } = fake(role)
  const init: RequestInit = { method, headers: { origin: ORIGIN } }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { origin: ORIGIN, 'content-type': 'application/json' }
  }
  const res = await handleApi(
    new Request(`${ORIGIN}/api/accounts/${ACC}${path}`, init),
    { ...env, ...extra },
    { verify, directory: dir }
  )
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
    calls,
  }
}

describe('computer membership refresh', () => {
  it.each([
    ['PUT', '/role'],
    ['DELETE', ''],
  ])(
    'updates only the affected organisation after %s',
    async (method, suffix) => {
      const jobs: unknown[] = []
      const extra = {
        PROVISIONING_QUEUE: {
          send: async (job: unknown) => {
            jobs.push(job)
          },
        },
      } as unknown as Partial<Env>
      const path = '/members/' + USER + suffix
      const body = suffix ? { role: 'admin' } : undefined
      expect((await call('member', method, path, body, extra)).status).toBe(403)
      expect(jobs).toHaveLength(0)
      expect((await call('owner', method, path, body, extra)).status).toBe(200)
      expect(jobs).toEqual([
        expect.objectContaining({
          kind: 'box.users',
          account_id: ACC,
          box_id: 'b7k2mq',
        }),
      ])
    }
  )
})

describe('GET team', () => {
  it('hides the account from an outsider', async () => {
    expect((await call(null, 'GET', '/team')).status).toBe(404)
  })

  it('gives a User names and roles only', async () => {
    const { status, body } = await call('member', 'GET', '/team')
    expect(status).toBe(200)
    expect(body.members).toContainEqual({
      uid: USER,
      name: 'member',
      role: 'member',
    })
    expect(JSON.stringify(body)).not.toContain('@acme.example')
    expect(body.boxes).toEqual([])
  })

  it('gives an Admin addresses, box places and open invites', async () => {
    const { body } = await call('admin', 'GET', '/team')
    expect(body.boxes).toEqual([{ id: 'b7k2mq', label: 'Sales' }])
    const members = body.members as Record<string, unknown>[]
    expect(members.find((m) => m.uid === USER)?.boxes).toEqual(['b7k2mq'])
    expect(members.find((m) => m.invited)).toMatchObject({
      inviteId: INVITE,
      email: 'new@acme.example',
    })
  })
})

describe('invites', () => {
  it('lets an Admin invite, with the address cleaned', async () => {
    const r = await call('admin', 'POST', '/invites', {
      email: ' New@Acme.Example ',
    })
    expect(r.status).toBe(202)
    expect(r.calls).toEqual(['invite new@acme.example'])
  })

  it('refuses a User and a bad address', async () => {
    expect(
      (await call('member', 'POST', '/invites', { email: 'a@b.test' })).status
    ).toBe(403)
    expect(
      (await call('owner', 'POST', '/invites', { email: 'nope' })).status
    ).toBe(400)
    expect((await call('owner', 'POST', '/invites', [1])).status).toBe(400)
  })

  it('sends again and takes back an invite', async () => {
    expect(
      (await call('admin', 'POST', `/invites/${INVITE}/resend`, {})).calls
    ).toEqual([`resend ${INVITE}`])
    expect((await call('admin', 'DELETE', `/invites/${INVITE}`)).calls).toEqual(
      [`cancel ${INVITE}`]
    )
  })
})

describe('roles and removal', () => {
  it('lets only an Owner change a role', async () => {
    expect(
      (await call('admin', 'PUT', `/members/${USER}/role`, { role: 'admin' }))
        .status
    ).toBe(403)
    const r = await call('owner', 'PUT', `/members/${USER}/role`, {
      role: 'admin',
    })
    expect(r.calls).toEqual([`role ${USER} admin`])
    expect(
      (await call('owner', 'PUT', `/members/${USER}/role`, { role: 'god' }))
        .status
    ).toBe(400)
  })

  it('lets an Admin remove a User, but not an Admin', async () => {
    expect((await call('admin', 'DELETE', `/members/${USER}`)).calls).toEqual([
      `remove ${USER}`,
    ])
    expect((await call('admin', 'DELETE', `/members/${ADMIN}`)).status).toBe(
      403
    )
    expect((await call('owner', 'DELETE', `/members/${ADMIN}`)).status).toBe(
      200
    )
  })

  it('answers 404 for a person who is not on the team', async () => {
    const stranger = '554503e8-c46d-48e2-80f3-a6e05ee4278b'
    expect((await call('owner', 'DELETE', `/members/${stranger}`)).status).toBe(
      404
    )
  })
})

describe('the Arc Forge account', () => {
  const staff = { STAFF_ACCOUNT_ID: ACC }

  it('refuses invites and removals: the staff roster owns its members', async () => {
    const invite = await call(
      'owner',
      'POST',
      '/invites',
      { email: 'a@b.test' },
      staff
    )
    expect(invite.status).toBe(409)
    expect(invite.calls).toEqual([])
    const remove = await call(
      'owner',
      'DELETE',
      `/members/${USER}`,
      undefined,
      staff
    )
    expect(remove.status).toBe(409)
    expect(remove.calls).toEqual([])
  })

  it('still checks the role first, and still allows role changes', async () => {
    expect(
      (await call(null, 'POST', '/invites', { email: 'a@b.test' }, staff))
        .status
    ).toBe(404)
    expect(
      (
        await call(
          'owner',
          'PUT',
          `/members/${USER}/role`,
          { role: 'admin' },
          staff
        )
      ).calls
    ).toEqual([`role ${USER} admin`])
  })
})

describe('PUT signin-rule', () => {
  it('lets the Owner pick the rule', async () => {
    const r = await call('owner', 'PUT', '/signin-rule', {
      rule: 'security-key',
    })
    expect(r.status).toBe(200)
    expect(r.calls).toEqual(['rule security-key'])
  })

  it.each(['admin', 'member'] as const)('refuses an %s', async (role) => {
    const r = await call(role, 'PUT', '/signin-rule', { rule: 'none' })
    expect(r.status).toBe(403)
    expect(r.calls).toEqual([])
  })

  it('hides the account from an outsider', async () => {
    const r = await call(null, 'PUT', '/signin-rule', { rule: 'none' })
    expect(r.status).toBe(404)
  })

  it('refuses an unknown rule', async () => {
    const r = await call('owner', 'PUT', '/signin-rule', { rule: 'yubikey' })
    expect(r.status).toBe(400)
    expect(r.calls).toEqual([])
  })

  it('shows every member the rule', async () => {
    expect((await call('member', 'GET', '/team')).body.signinRule).toBe(
      'second-step'
    )
  })
})

it('reads enrolled local computers through the Worker and rejects a stale edit', async () => {
  const db = await migratedD1('local-people')
  try {
    const revoked: string[] = []
    const service: NonNullable<Env['ARC_FORGE_GRANTS']> = {
      manages: async (account) => account === ACC,
      inventory: async (accountId, actorId) => ({
        accountId,
        actorId,
        membershipId: 'membership',
        organisationRole: 'member',
        expiresAt: Date.now() + 60000,
        computers: [
          {
            accountId,
            computerId: 'studio',
            gatewayId: 'gateway',
            generation: 1,
            verifiedLevels: ['viewer'],
            runtime: ['discover'],
            policy: ['discover'],
          },
        ],
      }),
      management: async () => ({
        allowed: ['viewer'],
        computers: [
          { id: 'studio', label: 'Studio Mac', agents: ['Local writer'] },
        ],
      }),
      revoke: async (_, uid) => {
        revoked.push(uid)
      },
    }
    const bound = { CHECKOUT_DB: db.d1, ARC_FORGE_GRANTS: service }
    const path = '/members/' + USER + '/access'
    expect(
      (await call('owner', 'GET', '/team', undefined, bound)).body
        .versionedGrants
    ).toBe(true)
    const read = await call('owner', 'GET', path, undefined, bound)
    expect(read.body.computers).toEqual([
      { id: 'studio', label: 'Studio Mac', agents: ['Local writer'] },
    ])
    const change = {
      expectedRevision: read.body.expectedRevision,
      assignment: { mode: 'restricted', byComputer: { studio: 'viewer' } },
    }
    expect((await call('member', 'PUT', path, change, bound)).status).toBe(403)
    expect((await call('owner', 'PUT', path, change, bound)).status).toBe(200)
    expect(revoked).toEqual([USER])
    expect((await call('owner', 'PUT', path, change, bound)).status).toBe(409)
    expect(
      (
        await call(
          'owner',
          'PUT',
          '/boxes/b7k2mq/users/' + USER,
          { level: 'operate' },
          bound
        )
      ).status
    ).toBe(409)
    service.manages = async () => {
      throw Error('unavailable')
    }
    expect((await call('owner', 'GET', '/team', undefined, bound)).status).toBe(
      503
    )
  } finally {
    await db.dispose()
  }
})
