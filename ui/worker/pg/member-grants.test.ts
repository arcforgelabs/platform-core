import { expect, it } from 'vitest'
import { d1Data, pgData } from '../db'
import { ConflictError, type AccountsDirectory } from '../keycloak'
import { handleTeam } from '../routes/team'
import { accessShadow } from './access'
import { migratedD1 } from './d1-migrated'
import { grantRevocation } from './grant-revocation'
import { memberGrants, type GrantPolicy } from './member-grants'
import { testPools } from './test-pool'

it('serializes membership edits, revokes earlier decisions and isolates account histories', async () => {
  const pools = await testPools()
  const made = await migratedD1('member-grants')
  try {
    const account = 'c00001'
    const actor = {
      uid: 'owner',
      name: 'Owner',
      email: 'owner@example.org',
      orgs: [],
    }
    const member = { ...actor, uid: '22222222-2222-4222-8222-222222222222' }
    const dir = {
      roleOf: async (_: string, uid: string) =>
        uid === actor.uid ? 'owner' : 'member',
      membershipsOf: async () => [{ id: account, name: 'A' }],
      members: async () => [{ ...member, role: 'member' }],
      boxUsers: async () => [{ ...member, level: 'operate' }],
      memberGroupPaths: async () => new Set(),
    } as unknown as AccountsDirectory
    for (const data of [
      d1Data(made.d1),
      pgData(pools, async () => ['b00001']),
    ]) {
      let membershipId = 'one'
      const invalidated: string[] = []
      const policy: GrantPolicy = {
        inventory: async (accountId, actorId) => ({
          accountId,
          actorId,
          membershipId,
          organisationRole: 'member',
          expiresAt: Date.now() + 60000,
          computers: [
            {
              accountId,
              computerId: 'b00001',
              gatewayId: 'gw',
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
            { id: 'b00001', label: 'Computer', agents: ['one', 'two'] },
          ],
        }),
        revoke: async (a, m) => {
          leases.revoke(a, m)
          invalidated.push(a + '/' + m)
        },
      }
      const grants = memberGrants(data, dir, policy)
      const shadow = accessShadow({
        enabled: true,
        directory: dir,
        load: grants.load,
      })
      const leases = grantRevocation((grant, cap) =>
        shadow.recheck(member, grant, cap)
      )
      const read = () => grants.get(actor, account, member.uid)
      const save = (rev: string, input: unknown) =>
        grants.save(actor, account, member.uid, rev, input)
      const viewer = { mode: 'all', defaultLevel: 'viewer' }
      const empty = { mode: 'restricted', byComputer: {} }
      const initial = await read()
      await expect(grants.get(actor, account, actor.uid)).rejects.toMatchObject(
        { status: 403 }
      )
      await expect(
        save(initial.expectedRevision, { mode: 'all', defaultLevel: 'admin' })
      ).rejects.toMatchObject({ status: 400 })
      await expect(
        save(initial.expectedRevision, {
          mode: 'restricted',
          byComputer: { b00002: 'viewer' },
        })
      ).rejects.toMatchObject({ status: 400 })
      const url = new URL(
        'https://console.example/api/accounts/' +
          account +
          '/members/' +
          member.uid +
          '/access'
      )
      const ctx = {
        url,
        identity: actor,
        data,
        dir,
        grantPolicy: policy,
        claws: {} as KVNamespace,
      }
      const get = await handleTeam(new Request(url), ctx)
      expect(get?.status).toBe(200)
      expect(await get?.json()).toEqual(initial)
      const put = () =>
        handleTeam(
          new Request(url, {
            method: 'PUT',
            body: JSON.stringify({
              expectedRevision: initial.expectedRevision,
              assignment: viewer,
            }),
          }),
          ctx
        )
      const result = await put()
      expect(result?.status).toBe(200)
      const first = (await result!.json()) as { grantRevision: string }
      const stale = await put()
      expect(stale?.status).toBe(409)
      expect(await stale?.json()).toEqual({
        error: 'conflict',
        latest: await read(),
      })
      await expect(
        save(initial.expectedRevision, empty)
      ).rejects.toBeInstanceOf(ConflictError)
      const [grant] = await shadow.visible(member, account)
      expect(grant.grantRevision).toBe(first.grantRevision)
      expect(await shadow.recheck(member, grant, 'discover')).toBe(true)
      const lease = await leases.subscribe(grant, 'discover')
      expect(lease?.signal.aborted).toBe(false)
      await save((await read()).expectedRevision, empty)
      expect(lease?.signal.aborted).toBe(true)
      expect(await lease?.current()).toBe(false)
      expect(await shadow.recheck(member, grant, 'discover')).toBe(false)
      expect(await shadow.visible(member, account)).toEqual([])
      expect(invalidated).toEqual([
        account + '/' + member.uid,
        account + '/' + member.uid,
      ])
      await save((await read()).expectedRevision, viewer)
      const old = await read()
      membershipId = 'two'
      expect((await read()).assignment).toEqual(empty)
      await expect(save(old.expectedRevision, viewer)).rejects.toBeInstanceOf(
        ConflictError
      )
      const db = await data.forAccount(account)
      expect(
        await db
          .prepare('SELECT count(*) AS n FROM member_grants WHERE account_id=?')
          .bind(account)
          .first('n')
      ).toBe(3)
      await save((await read()).expectedRevision, viewer)
      const beforeRoleChange = await read()
      const memberUrl = new URL(url.href.replace('/access', ''))
      const removal = await handleTeam(
        new Request(memberUrl, { method: 'DELETE' }),
        { ...ctx, url: memberUrl }
      )
      expect(removal?.status).toBe(501)
      expect(await read()).toEqual(beforeRoleChange)
      const roleUrl = new URL(url.href.replace('/access', '/role'))
      const rejected = {
        ...ctx,
        url: roleUrl,
        dir: {
          ...dir,
          setRole: async () => {
            throw new Error('rejected')
          },
        },
      }
      await expect(
        handleTeam(
          new Request(roleUrl, {
            method: 'PUT',
            body: JSON.stringify({ role: 'admin' }),
          }),
          rejected
        )
      ).rejects.toThrow('rejected')
      expect((await read()).assignment).toEqual(empty)
      await save((await read()).expectedRevision, viewer)
      const queued: unknown[] = []
      const reply = await handleTeam(
        new Request(roleUrl, {
          method: 'PUT',
          body: JSON.stringify({ role: 'admin' }),
        }),
        {
          ...ctx,
          url: roleUrl,
          dir: {
            ...dir,
            setRole: async () => {
              await expect(read()).rejects.toBeInstanceOf(ConflictError)
              expect(await shadow.visible(member, account)).toEqual([])
            },
          },
          claws: {
            get: async () =>
              JSON.stringify([
                { name: 'b00001', account, hostname: 'box.example.org' },
              ]),
          } as unknown as KVNamespace,
          queue: {
            send: async (job: unknown) => {
              queued.push(job)
            },
          } as unknown as Queue<unknown>,
          grantPolicy: {
            ...policy,
            revoke: async () => {
              throw new Error('unavailable')
            },
          },
        } as typeof ctx
      )
      expect(reply?.status).toBe(202)
      expect(queued).toHaveLength(1)
      // Even with the original role visible again the old edit is invalid.
      expect((await read()).assignment).toEqual(empty)
      await expect(
        save(beforeRoleChange.expectedRevision, viewer)
      ).rejects.toBeInstanceOf(ConflictError)
      expect(
        await db
          .prepare(
            "SELECT action FROM account_audit WHERE account_id=? AND actor_uid=? AND action='role.set'"
          )
          .bind(account, actor.uid)
          .first('action')
      ).toBe('role.set')
    }
    const b = await pgData(pools, async () => []).forAccount('c00002')
    expect(
      (await b.prepare('SELECT * FROM member_grants').all()).results
    ).toEqual([])
    await expect(
      b.prepare('UPDATE member_grants SET assignment=NULL').run()
    ).rejects.toThrow(/permission denied/)
  } finally {
    await made.dispose()
    await pools.pg.close()
  }
}, 60000)
