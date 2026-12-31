import { expect, it, vi } from 'vitest'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory } from '../keycloak'

it('authorizes each Host order against the session and the current enrollment', async () => {
  const origin = 'https://console.example',
    accountId = 'c7k2mq'
  let owner = true
  const placement = {
    kind: 'local',
    computerId: crypto.randomUUID(),
    generation: 2,
    offerId: 'team',
  }
  const source = { kind: 'template', id: 'default', revision: 'v1' }
  const load = vi.fn(async () => ({
    computers: [{ ...placement, label: 'Office PC' }],
    source,
    pending: null,
    grantRevision: 'g1',
  }))
  const quote = vi.fn(async () => ({ orderId: 'o1' }))
  const accept = vi.fn(async () => 'accepted')
  const env = {
    CONSOLE_ORIGIN: origin,
    ARC_FORGE_HOST: { load, quote, accept },
  } as unknown as Env
  const directory = {
    roleOf: async () => (owner ? 'owner' : 'member'),
  } as unknown as AccountsDirectory
  const call = (body?: unknown) =>
    handleApi(
      new Request(origin + '/api/accounts/' + accountId + '/host-orders', {
        method: body ? 'POST' : 'GET',
        headers: { origin, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
      {
        directory,
        verify: async () => ({
          uid: 'sam',
          email: 'sam@example.test',
          orgs: [],
          name: 'Sam',
        }),
      }
    )
  const request = {
    requestId: crypto.randomUUID(),
    name: 'Scout',
    source,
    grantRevision: 'g1',
    placement,
  }
  expect((await call()).status).toBe(200)
  expect(
    (
      await call({
        ...request,
        action: 'quote',
        placement: { ...placement, generation: 1 },
      })
    ).status
  ).toBe(409)
  expect(quote).not.toHaveBeenCalled()
  expect(
    (
      await call({
        ...request,
        action: 'quote',
        actorId: 'other',
        accountId: 'c12345',
        cpu: 64,
      })
    ).status
  ).toBe(200)
  expect(quote).toHaveBeenCalledWith({ actorId: 'sam', accountId }, request)
  owner = false
  expect(
    (await call({ action: 'accept', orderId: 'o1', revision: 'q1' })).status
  ).toBe(403)
  expect((await call()).status).toBe(403)
  expect(accept).not.toHaveBeenCalled()
})
