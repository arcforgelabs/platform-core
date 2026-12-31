import { expect, it } from 'vitest'
import type { ConsolePilot } from './console-pilot'
import { handleApi, type Env } from './index'
import type { AccountsDirectory } from './keycloak'

it('keeps the pilot behind session, origin, current membership and exact agent checks', async () => {
  const accountId = 'c7k2mq',
    actorId = 'user',
    grantRevision = 'r1'
  const computer = {
    computerId: 'machine',
    gatewayId: 'gateway',
    generation: 1,
  }
  const target = {
    ...computer,
    scope: 'agent',
    agentId: 'two',
    upstreamAgentId: 'second',
  }
  const agents = [
    { ...computer, agentId: 'one', upstreamAgentId: 'first' },
    target,
  ]
  const expiresAt = Date.now() + 60000
  let member = true,
    open = true,
    stale = false,
    revoked = false
  const pilot: ConsolePilot = {
    enabled: (id) => id === accountId,
    gateways: {
      load: async () => ({
        origin: 'https://gateway.example',
        inventory: {
          version: 1,
          accountId,
          computer,
          inventoryRevision: 'i1',
          agents,
        },
        runtime: {
          ...computer,
          accountId,
          ids: ['first', 'second'],
          observedAt: Date.now() - (stale ? 180001 : 0),
        },
        samples: [],
        backups: [],
        permits: () => true,
      }),
      access: {
        visible: async () =>
          revoked
            ? []
            : [
                {
                  ...computer,
                  organisationRole: 'member',
                  version: 1,
                  accountId,
                  actorId,
                  grantRevision,
                  expiresAt,
                  capabilities: open
                    ? ['discover', 'agent.open']
                    : ['discover'],
                },
              ],
      },
    },
  }
  const origin = 'https://console.example'
  const path = origin + '/api/accounts/' + accountId + '/agents'
  const env = {
    CONSOLE_ORIGIN: origin,
    CLAWS: { get: async () => null },
  } as unknown as Env
  const deps = {
    pilot,
    verify: async () => ({
      uid: actorId,
      email: 'user@example.org',
      name: '',
      orgs: [],
    }),
    directory: {
      accountsOf: async () =>
        member ? [{ id: accountId, role: 'member', name: 'Example' }] : [],
    } as unknown as AccountsDirectory,
  }
  expect(
    (
      await handleApi(
        new Request(path.replace('/agents', '/systems')),
        env,
        deps
      )
    ).status
  ).toBe(404)
  const resolve = (selection = target, from = origin) =>
    handleApi(
      new Request(path + '/resolve', {
        method: 'POST',
        headers: { origin: from, 'content-type': 'application/json' },
        body: JSON.stringify({ actorId, grantRevision, target: selection }),
      }),
      env,
      deps
    )
  expect(
    (await handleApi(new Request(path), env, { ...deps, pilot: undefined }))
      .status
  ).toBe(404)
  expect(
    await (await handleApi(new Request(path), env, deps)).json()
  ).toMatchObject({ actorId, agents: [{ agentId: 'one' }, { agentId: 'two' }] })
  expect((await resolve(target, 'https://other.example')).status).toBe(403)
  expect(await (await resolve()).json()).toEqual({
    href: 'https://gateway.example/new?agent=second',
  })
  expect((await resolve({ ...target, upstreamAgentId: 'first' })).status).toBe(
    404
  )
  expect((await resolve({ ...target, generation: 2 })).status).toBe(404)
  stale = true
  expect((await resolve()).status).toBe(404)
  expect(
    await (await handleApi(new Request(path), env, deps)).json()
  ).toMatchObject({
    agents: [],
    machines: [
      { target: { computerId: 'machine' }, desktop: null, metrics: null },
    ],
  })
  stale = false
  open = false
  expect((await resolve()).status).toBe(404)
  revoked = true
  expect((await handleApi(new Request(path), env, deps)).status).toBe(404)
  revoked = false
  member = false
  expect((await handleApi(new Request(path), env, deps)).status).toBe(404)
})
