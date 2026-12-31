import { afterEach, describe, expect, it, vi } from 'vitest'
import { installation } from './installation'
import { directoryFrom, newAccountId } from './keycloak'

const env = {
  KEYCLOAK_ADMIN_ORIGIN: 'https://admin.example',
  KEYCLOAK_ISSUER: 'https://accounts.example/realms/arcforge',
  KEYCLOAK_CLIENT_ID: 'console',
  KEYCLOAK_CLIENT_SECRET: 'fixture-secret',
  KEYCLOAK_ACCESS_CLIENT_ID: 'fixture-id',
  KEYCLOAK_ACCESS_CLIENT_SECRET: 'fixture-access',
}

afterEach(() => vi.unstubAllGlobals())

describe('directoryFrom with the default fetch', () => {
  it('calls the global fetch plainly, as the Workers runtime requires', async () => {
    // The Workers runtime throws "Illegal invocation" when fetch runs with
    // another object as `this` (CONSOLE-1). This stub does the same.
    const seen: string[] = []
    vi.stubGlobal('fetch', function (this: unknown, input: RequestInfo | URL) {
      if (this !== undefined && this !== globalThis)
        throw new TypeError('Illegal invocation')
      seen.push(String(input))
      return Promise.resolve(
        String(input).endsWith('/token')
          ? Response.json({ access_token: 't', expires_in: 60 })
          : Response.json([])
      )
    })
    const dir = directoryFrom(env)
    expect(dir).not.toBeNull()
    await dir!.accountsOf('00000000-0000-0000-0000-000000000000')
    expect(seen[0]).toBe(`${env.KEYCLOAK_ISSUER}/protocol/openid-connect/token`)
  })
})

describe('account names', () => {
  it('shows the name the customer typed, without the account ID that Keycloak needs', async () => {
    const uid = '00000000-0000-0000-0000-000000000001'
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/token'))
        return Promise.resolve(
          Response.json({ access_token: 't', expires_in: 60 })
        )
      if (url.includes(`/members/${uid}/organizations`))
        return Promise.resolve(
          Response.json([
            {
              id: 'o1',
              alias: installation.staffAccount,
              name: `Arc Forge (${installation.staffAccount})`,
            },
            {
              id: 'o2',
              alias: 'c7k2mq',
              name: `Acme (${installation.staffAccount})`,
            },
          ])
        )
      if (url.includes('/groups'))
        return Promise.resolve(
          Response.json([{ id: 'g', name: 'owners', path: '/owners' }])
        )
      return Promise.resolve(Response.json([]))
    })
    const accounts = await directoryFrom(env)!.accountsOf(uid)
    expect(accounts.map((a) => a.name).sort()).toEqual([
      `Acme (${installation.staffAccount})`,
      'Arc Forge',
    ])
  })
})

describe('box user lists', () => {
  it('gives every member every box by default, by role, less the no-access list', async () => {
    const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`
    const groups: Record<string, { id: string; members: number[] }> = {
      owners: { id: 'g1', members: [1] },
      admins: { id: 'g2', members: [2] },
      'boxes/c0test/operate': { id: 'g3', members: [4] },
      'boxes/c0test/administer': { id: 'g4', members: [3] },
      'boxes/c0test/blocked': { id: 'g5', members: [5] },
    }
    const user = (n: number) => ({
      id: id(n),
      email: `p${n}@acme.example`,
      enabled: n !== 6,
      emailVerified: true,
    })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/token'))
        return Response.json({ access_token: 't', expires_in: 60 })
      if (url.includes('?q=alias'))
        return Response.json([
          { id: 'o1', alias: 'c0test', name: 'Golden Test (c0test)' },
        ])
      const byPath = url.split('/groups/group-by-path/')[1]
      if (byPath) {
        const g = groups[byPath]
        return g
          ? Response.json({ id: g.id, name: byPath, path: `/${byPath}` })
          : new Response(null, { status: 404 })
      }
      const gid = url.match(/\/groups\/(g\d)\/members/)?.[1]
      if (gid)
        return Response.json(
          Object.values(groups)
            .find((g) => g.id === gid)!
            .members.map(user)
        )
      if (url.includes('/o1/members?'))
        return Response.json([1, 2, 3, 4, 5, 6].map(user))
      return Response.json([])
    })
    const users = await directoryFrom(env)!.boxUsers('c0test', 'c0test')
    expect(Object.fromEntries(users.map((u) => [u.email, u.level]))).toEqual({
      'p1@acme.example': 'administer',
      'p2@acme.example': 'administer',
      'p3@acme.example': 'administer',
      'p4@acme.example': 'operate',
    })
  })

  it('makes both box groups, so the gateway can read the list', async () => {
    const uid = '00000000-0000-0000-0000-000000000001'
    const groups = new Map<string, string>()
    const puts: string[] = []
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.endsWith('/token'))
          return Response.json({ access_token: 't', expires_in: 60 })
        if (url.includes('?q=alias'))
          return Response.json([
            { id: 'o1', alias: 'c0test', name: 'Golden Test (c0test)' },
          ])
        if (url.includes(`/members/${uid}/groups`)) return Response.json([])
        const byPath = url.split('/groups/group-by-path/')[1]
        if (byPath) {
          const id = groups.get(byPath)
          return id
            ? Response.json({
                id,
                name: byPath.split('/').pop(),
                path: `/${byPath}`,
              })
            : new Response(null, { status: 404 })
        }
        if (method === 'POST' && url.includes('/groups')) {
          const name = JSON.parse(String(init?.body)).name as string
          const parent = url.match(/groups\/([^/]+)\/children/)?.[1]
          const parentPath = [...groups].find(([, id]) => id === parent)?.[0]
          const path = parentPath ? `${parentPath}/${name}` : name
          groups.set(path, `g${groups.size}`)
          return new Response(null, { status: 201 })
        }
        if (method === 'PUT') {
          puts.push(url.split('/organizations/o1')[1])
          return new Response(null, { status: 204 })
        }
        return Response.json([])
      }
    )
    await directoryFrom(env)!.setBoxUser('c0test', 'c0test', uid, 'administer')
    expect([...groups.keys()].sort()).toEqual([
      'boxes',
      'boxes/c0test',
      'boxes/c0test/administer',
      'boxes/c0test/operate',
    ])
    expect(puts).toEqual([
      `/groups/${groups.get('boxes/c0test/administer')}/members/${uid}`,
    ])
  })
})

describe('box support authority', () => {
  it('round-trips the stock full group attribute without replacing other metadata', async () => {
    let group = {
      id: 'g1',
      name: 'b4x9tz',
      path: '/boxes/b4x9tz',
      description: 'Keep this',
      attributes: { other: ['keep'] } as Record<string, string[]>,
    }
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/token'))
          return Response.json({ access_token: 't', expires_in: 60 })
        if (url.includes('?q=alias'))
          return Response.json([{ id: 'o1', alias: 'cqrs00', name: 'Quarry' }])
        if (
          url.endsWith(
            '/groups/group-by-path/boxes/b4x9tz?briefRepresentation=false'
          )
        )
          return Response.json(group)
        if (url.endsWith('/groups/g1') && init?.method === 'PUT') {
          group = { ...group, ...JSON.parse(String(init.body)) }
          return new Response(null, { status: 204 })
        }
        throw new Error('Unexpected stock API request: ' + url)
      }
    )
    const directory = directoryFrom(env)!
    const grant = {
      until: '2026-11-19T00:00:00.000Z',
      at: '2026-11-18T00:00:00.000Z',
      granted_by: '11111111-1111-4111-8111-111111111111',
      reason: 'SSH proof',
    }
    await directory.setSupportGrant('cqrs00', 'b4x9tz', grant)
    expect(await directory.supportGrant('cqrs00', 'b4x9tz')).toEqual(grant)
    expect(group.attributes.other).toEqual(['keep'])
    expect(group.description).toBe('Keep this')
    await directory.setSupportGrant('cqrs00', 'b4x9tz', {
      ...grant,
      until: null,
    })
    expect(await directory.supportGrant('cqrs00', 'b4x9tz')).toMatchObject({
      until: null,
    })
    group.attributes.support_grant = ['{"until":"forever"}']
    await expect(directory.supportGrant('cqrs00', 'b4x9tz')).rejects.toThrow(
      'invalid support grant'
    )
  })
})

describe('staff support access lines', () => {
  it('keeps other attributes and refuses a line over 255 characters', async () => {
    let group = {
      id: 'g1',
      name: 'b4x9tz',
      path: '/boxes/b4x9tz',
      description: 'Keep this',
      attributes: { support_grant: ['{}'] } as Record<string, string[]>,
    }
    let org: Record<string, unknown> = {
      id: 'o1',
      alias: 'cqrs00',
      name: 'Quarry',
      attributes: { owner_email: ['p@x'] },
    }
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/token'))
          return Response.json({ access_token: 't', expires_in: 60 })
        if (url.includes('?q=alias')) return Response.json([org])
        if (
          url.endsWith(
            '/groups/group-by-path/boxes/b4x9tz?briefRepresentation=false'
          )
        )
          return Response.json(group)
        if (url.endsWith('/groups/g1') && init?.method === 'PUT') {
          group = { ...group, ...JSON.parse(String(init.body)) }
          return new Response(null, { status: 204 })
        }
        if (url.endsWith('/organizations/o1') && init?.method === 'PUT') {
          org = JSON.parse(String(init.body))
          return new Response(null, { status: 204 })
        }
        throw new Error('Unexpected stock API request: ' + url)
      }
    )
    const directory = directoryFrom(env)!
    await directory.setSupportGrants('cqrs00', 'b4x9tz', ['a', 'b'])
    expect(await directory.supportGrants('cqrs00', 'b4x9tz')).toEqual([
      'a',
      'b',
    ])
    expect(group.attributes.support_grant).toEqual(['{}'])
    expect(group.description).toBe('Keep this')
    await directory.setSupportGrants('cqrs00', null, ['c'])
    expect(await directory.supportGrants('cqrs00', null)).toEqual(['c'])
    expect((org.attributes as Record<string, string[]>).owner_email).toEqual([
      'p@x',
    ])
    await expect(
      directory.setSupportGrants('cqrs00', null, ['x'.repeat(256)])
    ).rejects.toThrow('too long')
  })
})

describe('adopted account Owner', () => {
  // An adopted account (createAccountFor) has no creator. The member whose
  // checked email is its owner_email becomes Owner; nobody else does.
  const uid = '00000000-0000-0000-0000-000000000002'
  function keycloak(person: Record<string, unknown>) {
    const puts: string[] = []
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.endsWith('/token'))
          return Response.json({ access_token: 't', expires_in: 60 })
        if (url.includes(`/members/${uid}/organizations`))
          return Response.json([
            {
              id: 'o1',
              alias: 'c7k2mq',
              name: 'Acme (c7k2mq)',
              attributes: { owner_email: ['owner@acme.example'] },
            },
          ])
        if (url.includes(`/members/${uid}/groups`)) return Response.json([])
        if (url.includes('/groups/group-by-path/owners'))
          return Response.json({ id: 'go', name: 'owners', path: '/owners' })
        if (url.includes('/groups/go/members') && method === 'GET')
          return Response.json([])
        if (url.endsWith(`/organizations/o1/members/${uid}`))
          return Response.json({ id: uid, ...person })
        if (method === 'PUT') {
          puts.push(url.split('/organizations/o1')[1])
          return new Response(null, { status: 204 })
        }
        return Response.json([])
      }
    )
    return puts
  }

  it('makes the member with the checked owner email the Owner', async () => {
    const puts = keycloak({ email: 'Owner@Acme.example', emailVerified: true })
    const accounts = await directoryFrom(env)!.accountsOf(uid)
    expect(accounts).toEqual([{ id: 'c7k2mq', name: 'Acme', role: 'owner' }])
    expect(puts).toEqual([`/groups/go/members/${uid}`])
  })

  it('lists the same accounts for staff without healing an Owner', async () => {
    const puts = keycloak({ email: 'Owner@Acme.example', emailVerified: true })
    expect(await directoryFrom(env)!.membershipsOf(uid)).toEqual([
      { id: 'c7k2mq', name: 'Acme' },
    ])
    expect(puts).toEqual([])
  })

  it('does not make Owner a member with another or an unchecked email', async () => {
    for (const person of [
      { email: 'someone@acme.example', emailVerified: true },
      { email: 'owner@acme.example', emailVerified: false },
    ]) {
      const puts = keycloak(person)
      const accounts = await directoryFrom(env)!.accountsOf(uid)
      expect(accounts[0].role).toBe('member')
      expect(puts).toEqual([])
    }
  })
})

describe('staff support group', () => {
  // Citadel's Support role (staff.ts) is one Organization group of the Arc
  // Forge account, matched by its full path.
  const uid = '00000000-0000-0000-0000-000000000003'
  function keycloak(groups: { path: string }[] | null) {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/token'))
        return Response.json({ access_token: 't', expires_in: 60 })
      if (url.includes('?q='))
        return Response.json([
          { id: 'o1', alias: installation.staffAccount, name: 'Arc Forge' },
        ])
      if (url.includes(`/members/${uid}/groups`))
        return groups
          ? Response.json(groups)
          : new Response(null, { status: 404 })
      return Response.json([])
    })
  }

  it('finds a member of staff/support only', async () => {
    keycloak([{ path: '/staff/support' }])
    expect(
      await directoryFrom(env)!.inGroup(
        installation.staffAccount,
        uid,
        'staff/support'
      )
    ).toBe(true)
    for (const groups of [
      [{ path: '/support' }],
      [{ path: '/admins' }],
      [],
      null,
    ]) {
      keycloak(groups)
      expect(
        await directoryFrom(env)!.inGroup(
          installation.staffAccount,
          uid,
          'staff/support'
        )
      ).toBe(false)
    }
  })
})

describe('staff account search', () => {
  // Read only: the email search looks in each account's members, and the
  // edge gives no realm user search (tofu/keycloak-host admin-api.tf).
  function keycloak(count: number, holder: string) {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/token'))
          return Response.json({ access_token: 't', expires_in: 60 })
        calls.push(`${init?.method ?? 'GET'} ${url}`)
        expect(url).toContain('/admin/realms/arcforge/organizations')
        if (url.includes('/organizations?first=0'))
          return Response.json(
            Array.from({ length: count }, (_, i) => {
              const alias = 'c' + String(i).padStart(5, '0')
              return { id: 'o' + i, alias, name: `Acme ${i} (${alias})` }
            })
          )
        const member = url.match(/organizations\/(o\d+)\/members\?search=/)
        if (member)
          return Response.json(
            member[1] === holder ? [{ id: 'u', email: 'Pat@Acme.example' }] : []
          )
        return Response.json([])
      }
    )
    return calls
  }

  it('finds the accounts that hold an exact email, and changes nothing', async () => {
    const calls = keycloak(3, 'o1')
    expect(
      await directoryFrom(env)!.accountsWithEmail('pat@acme.example')
    ).toEqual({
      accounts: [{ id: 'c00001', name: 'Acme 1' }],
      complete: true,
    })
    expect(calls.every((c) => c.startsWith('GET '))).toBe(true)
    expect(calls.filter((c) => c.includes('exact=true'))).toHaveLength(3)
  })

  it('says when there were more accounts than it may look in', async () => {
    keycloak(101, 'o100')
    expect(
      await directoryFrom(env)!.accountsWithEmail('pat@acme.example')
    ).toEqual({ accounts: [], complete: false })
  })
})

describe('staff support group changes', () => {
  it('makes staff/support on the first add, then adds and takes the person', async () => {
    const uid = '00000000-0000-0000-0000-000000000004'
    const groups = new Map<string, string>()
    const writes: string[] = []
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.endsWith('/token'))
          return Response.json({ access_token: 't', expires_in: 60 })
        if (url.includes('?q=alias'))
          return Response.json([
            { id: 'o1', alias: installation.staffAccount, name: 'Arc Forge' },
          ])
        const byPath = url.split('/groups/group-by-path/')[1]
        if (byPath) {
          const id = groups.get(byPath)
          return id
            ? Response.json({
                id,
                name: byPath.split('/').pop(),
                path: `/${byPath}`,
              })
            : new Response(null, { status: 404 })
        }
        if (method === 'POST' && url.includes('/groups')) {
          const name = JSON.parse(String(init?.body)).name as string
          const parent = url.match(/groups\/([^/]+)\/children/)?.[1]
          const parentPath = [...groups].find(([, id]) => id === parent)?.[0]
          groups.set(
            parentPath ? `${parentPath}/${name}` : name,
            `g${groups.size}`
          )
          return new Response(null, { status: 201 })
        }
        if (method === 'PUT' || method === 'DELETE') {
          writes.push(`${method} ${url.split('/organizations/o1')[1]}`)
          return new Response(null, { status: 204 })
        }
        return Response.json([])
      }
    )
    const dir = directoryFrom(env)!
    await dir.setInGroup(installation.staffAccount, uid, 'staff/support', true)
    await dir.setInGroup(installation.staffAccount, uid, 'staff/support', false)
    const g = groups.get('staff/support')
    expect([...groups.keys()].sort()).toEqual(['staff', 'staff/support'])
    expect(writes).toEqual([
      `PUT /groups/${g}/members/${uid}`,
      `DELETE /groups/${g}/members/${uid}`,
    ])
  })
})

it.each([
  ['/owners', true, true, true],
  ['/staff/support', true, true, true],
  ['/admins', true, true, false],
  ['/owners', false, true, false],
  ['/owners', true, false, false],
  ['/owners/other', true, true, false],
] as const)(
  'checks exact Staff group %s, enabled %s and verified email %s',
  async (path, enabled, emailVerified, allowed) => {
    const id = '22222222-2222-4222-8222-222222222222'
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/token'))
        return Response.json({ access_token: 't', expires_in: 60 })
      if (url.includes('alias%3Ac11111'))
        return Response.json([{ id: 'staff', alias: 'c11111' }])
      if (url.endsWith('/staff/members/' + id))
        return Response.json({
          id,
          enabled,
          emailVerified,
          email: 'person@example.test',
        })
      if (url.includes('/staff/members/' + id + '/groups?'))
        return Response.json([{ path }])
      throw new Error('unexpected directory request')
    })
    expect(
      await directoryFrom(env)!.verifiedMemberInAnyGroup!('c11111', id, [
        'staff/support',
        'owners',
      ])
    ).toBe(allowed)
  }
)

describe('organization invitation recovery', () => {
  const email = 'owner@example.test'
  const uid = 'creator'
  const expired = '00000000-0000-0000-0000-000000000001'
  const other = '00000000-0000-0000-0000-000000000002'
  const original = {
    id: 'old',
    alias: 'c11111',
    name: 'First (c11111)',
    attributes: { created_by: [uid] },
  }

  function provider(options: { conflict?: string; populated?: boolean } = {}) {
    const orgs = [original]
    const invites = new Map([
      [other, { email: 'someone@example.test', status: 'PENDING' }],
      [expired, { email: email.toUpperCase(), status: 'EXPIRED' }],
    ])
    const sent: string[] = []
    let fail = false
    const dir = directoryFrom(env, async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/token'))
        return Response.json({ access_token: 't', expires_in: 60 })
      const path = url.pathname.split('/organizations')[1]
      const status = (code: number) => new Response(null, { status: code })
      if (!path) {
        if (init?.method === 'POST') {
          const org = JSON.parse(String(init.body))
          if (orgs.some((o) => o.alias === org.alias)) return status(409)
          orgs.push({ ...org, id: org.alias })
          return status(201)
        }
        return Response.json([...orgs])
      }
      if (init?.method === 'PUT' && path === '/' + orgs[1]?.alias) {
        orgs[1] = JSON.parse(String(init.body))
        return status(204)
      }
      if (path.endsWith('/groups')) return status(404)
      if (path.includes('/group-by-path/')) return Response.json({ id: 'g' })
      if (path.endsWith('/invitations'))
        return Response.json(
          path.startsWith('/old/')
            ? [...invites].map(([id, i]) => ({ id, ...i }))
            : sent.includes(path.split('/')[1])
              ? [{ id: expired, email, status: 'PENDING' }]
              : []
        )
      if (init?.method === 'DELETE' && path === '/old/invitations/' + expired) {
        invites.delete(expired)
        return status(204)
      }
      if (path.endsWith('/resend')) {
        sent.push(path.split('/')[3])
        return status(204)
      }
      if (path.includes('/members/invite-')) {
        if (fail) return status(503)
        if (options.conflict)
          return Response.json(
            { errorMessage: options.conflict },
            { status: 409 }
          )
        if (path.startsWith('/old/') && invites.has(expired)) return status(409)
        sent.push(path.split('/')[1])
        return status(204)
      }
      if (path.endsWith('/members'))
        return Response.json(options.populated ? [{ id: 'other' }] : [])
      throw Error(path)
    })!
    return {
      dir,
      orgs,
      sent,
      invites,
      setFailure(value: boolean) {
        fail = value
      },
    }
  }

  it('recovers a partial create without taking over a different pending account', async () => {
    const p = provider()
    p.setFailure(true)
    await expect(
      p.dir.createAccount(uid, 'Second', { email })
    ).rejects.toMatchObject({ status: 503 })
    p.setFailure(false)
    const result = await p.dir.createAccount(uid, ' Second ', { email })
    expect(result).toEqual({
      id: p.orgs[1].alias,
      name: 'Second',
      pending: true,
    })
    expect(p.orgs).toHaveLength(2)
    expect(p.sent).toEqual([result.id])
  })

  it('replaces only the expired creator invitation and leaves a different recipient alone', async () => {
    const p = provider()
    await p.dir.createAccount(uid, 'First', { email })
    expect(p.sent).toEqual(['old'])
    expect([...p.invites.keys()]).toEqual([other])
  })

  it('resends only the matching pending record and preserves its normal lifetime handling', async () => {
    const p = provider()
    p.invites.get(expired)!.status = 'PENDING'
    await p.dir.invite(original.alias, email)
    expect(p.sent).toEqual([expired])
    expect(p.invites.size).toBe(2)
  })

  it('never restores a past creator to a populated account', async () => {
    const p = provider({ populated: true })
    const made = await p.dir.createAccount(uid, 'First', { email })
    expect(made.id).not.toBe(original.alias)
    expect(p.sent).toEqual([made.id])
  })

  it('uses one organization across concurrent creates', async () => {
    const p = provider()
    const make = () => p.dir.createAccount(uid, 'Second', { email })
    const results = await Promise.allSettled([make(), make()])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(
      results.find((r) => r.status === 'rejected')?.reason.message
    ).toContain('in progress')
    expect(p.sent).toEqual([p.orgs[1].alias])
    expect(p.orgs).toHaveLength(2)
  })

  it('keeps the issued link when a paid order retries without an email claim', async () => {
    const p = provider()
    const make = () =>
      p.dir.createAccount(uid, 'First', { orderId: 'checkout-retry' })
    const made = await make()
    expect(await make()).toEqual(made)
    expect(made.id).not.toBe(original.alias)
    expect(p.sent).toEqual([made.id])
  })

  it('does not treat an unrelated invite as proof of delivery to a buyer', async () => {
    const p = provider()
    const make = () =>
      p.dir.createAccount(uid, 'First', { orderId: 'checkout-retry' })
    p.setFailure(true)
    await expect(make()).rejects.toMatchObject({ status: 503 })
    p.setFailure(false)
    p.sent.push(p.orgs[1].alias)
    await expect(make()).rejects.toThrow('check order invitations')
    expect(p.orgs).toHaveLength(2)
  })

  it.each([
    ['User already a member of the organization', 'already a member'],
    ['User already has a pending invitation', 'invitation conflict'],
    ['unexpected conflict', 'invitation conflict'],
  ])(
    'reports a provider conflict accurately for %s',
    async (conflict, expected) => {
      const p = provider({ conflict })
      await expect(
        p.dir.invite(original.alias, 'new@example.test')
      ).rejects.toThrow(expected)
    }
  )
})

it('maps all byte values evenly to the existing account alphabet', () => {
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz'
  const symbols = Array.from({ length: 256 }, (_, byte) => {
    const id = newAccountId((n) => new Uint8Array(n).fill(byte))
    expect(id).toBe('c' + id[1].repeat(5))
    return id[1]
  })
  expect(symbols.join('')).toBe(alphabet.repeat(8))
})
