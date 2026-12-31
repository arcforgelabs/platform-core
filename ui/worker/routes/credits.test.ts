import { describe, expect, it } from 'vitest'
import { HttpError } from '../authz'
import type { AccountsDirectory, Role } from '../keycloak'
import type { RouteContext } from './context'
import { creditsRoute, type TopUpsPort } from './credits'
import { handleSpend } from './spend'

const identity = {
  email: 'sam@acme.example',
  name: 'sam',
  uid: 'u-1',
  orgs: [],
}
const TOPUP = '0b0e7d3c-1111-4222-8333-444455556666'

function setup(role: Role) {
  const dir = {
    async roleOf(id: string, uid: string) {
      return id === 'c7k2mq' && uid === 'u-1' ? role : null
    },
  } as unknown as AccountsDirectory
  const created: unknown[] = []
  const port: TopUpsPort = {
    packs: async () => [
      { sku: 'credits-50', label: 'A$50', price_cents: 5000 },
    ],
    async create(input) {
      created.push(input)
      return { topup_id: TOPUP, url: 'https://checkout.stripe.com/c/x' }
    },
  }
  const call = async (path: string, method = 'POST', body?: unknown) => {
    const url = new URL(`https://platform.example${path}`)
    const ctx: RouteContext = { url, identity, dir, claws: {} as KVNamespace }
    const request = new Request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    })
    try {
      if (url.pathname.endsWith('/spend'))
        return await handleSpend(request, ctx)
      return await creditsRoute(() => port)(request, ctx)
    } catch (e) {
      if (e instanceof HttpError)
        return Response.json({ error: e.message }, { status: e.status })
      throw e
    }
  }
  return { call, created }
}

describe('spend authorisation', () => {
  it('denies non-owners and outsiders before accessing the ledger', async () => {
    const path = '/api/accounts/c7k2mq/spend'
    for (const role of ['member', 'admin'] as const)
      expect((await setup(role).call(path, 'GET'))?.status).toBe(403)
    expect(
      (await setup('owner').call('/api/accounts/c11111/spend', 'GET'))?.status
    ).toBe(404)
    expect((await setup('owner').call(path, 'GET'))?.status).toBe(503)
    expect((await setup('owner').call(path, 'POST'))?.status).toBe(405)
  })
})

describe('credit top-ups', () => {
  it('lets the Owner list packs and start a top-up for the account', async () => {
    const { call, created } = setup('owner')
    const list = await call('/api/accounts/c7k2mq/topups', 'GET')
    expect(await list?.json()).toEqual({
      packs: [{ sku: 'credits-50', label: 'A$50', price_cents: 5000 }],
    })
    const res = await call('/api/accounts/c7k2mq/topups', 'POST', {
      sku: 'credits-50',
    })
    expect(res?.status).toBe(201)
    expect(await res?.json()).toEqual({
      topup_id: TOPUP,
      url: 'https://checkout.stripe.com/c/x',
    })
    expect(created).toEqual([
      { accountId: 'c7k2mq', uid: 'u-1', sku: 'credits-50' },
    ])
  })

  it.each(['admin', 'member'] as Role[])('refuses a %s', async (role) => {
    const { call, created } = setup(role)
    for (const method of ['GET', 'POST'])
      expect(
        (await call('/api/accounts/c7k2mq/topups', method, { sku: 'x' }))
          ?.status
      ).toBe(403)
    expect(created).toHaveLength(0)
  })

  it('accepts only a pack name, on an account the caller is in', async () => {
    const { call, created } = setup('owner')
    for (const body of [{}, { sku: 'credits-50', amount: 1 }, { sku: 5 }])
      expect(
        (await call('/api/accounts/c7k2mq/topups', 'POST', body))?.status
      ).toBe(400)
    expect(
      (await call('/api/accounts/czzzzz/topups', 'POST', { sku: 'credits-50' }))
        ?.status
    ).toBe(404)
    expect(
      (await call('/api/accounts/c7k2mq/topups', 'PUT', { sku: 'credits-50' }))
        ?.status
    ).toBe(405)
    expect(await call('/api/accounts/c7k2mq/orders', 'GET')).toBeNull()
    expect(created).toHaveLength(0)
  })
})
