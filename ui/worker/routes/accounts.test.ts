import { describe, expect, it } from 'vitest'
import { HttpError } from '../authz'
import { Rejection } from '../checkout'
import type { AccountsDirectory, Role } from '../keycloak'
import {
  MAX_OWNED,
  accountName,
  accountsRoute,
  handleAccounts,
  type OrdersPort,
} from './accounts'
import type { RouteContext } from './context'

// An in-memory directory with the parts this route uses.
function fakeDirectory() {
  const accounts: { id: string; name: string; members: Map<string, Role> }[] =
    []
  const dir = {
    async roleOf(id: string, uid: string) {
      return accounts.find((a) => a.id === id)?.members.get(uid) ?? null
    },
    async accountsOf(uid: string) {
      return accounts
        .filter((a) => a.members.has(uid))
        .map((a) => ({ id: a.id, name: a.name, role: a.members.get(uid)! }))
    },
  } as unknown as AccountsDirectory
  return { dir, accounts }
}

const ORDER = '0b0e7d3c-1111-4222-8333-444455556666'
function fakeOrders() {
  const created: unknown[] = []
  const orders: OrdersPort = {
    resume: async () => ({
      state: 'embedded',
      client_secret: 'synthetic-private',
      publishable_key: 'pk_test_synthetic',
    }),
    products: async () => [{ sku: 'personal', label: 'Personal' }],
    async create(input) {
      created.push(input)
      return { order_id: ORDER }
    },
    async status(_accountId, orderId) {
      if (orderId !== ORDER) throw new Rejection(404, 'Order not found')
      return { status: 'pending' }
    },
    async firstStatus(uid, orderId) {
      if (uid !== 'u-1' || orderId !== ORDER)
        throw new Rejection(404, 'Order not found')
      return { status: 'paid', account_id: 'c7k2mq' }
    },
  }
  return { orders, created }
}

const identity = {
  email: 'sam@acme.example',
  name: 'sam',
  uid: 'u-1',
  orgs: [],
}

// As index.ts calls a route and maps its errors.
async function call(
  dir: AccountsDirectory | null,
  orders: OrdersPort,
  path: string,
  method = 'POST',
  body?: unknown
) {
  const url = new URL(`https://platform.example${path}`)
  const ctx: RouteContext = { url, identity, dir, claws: {} as KVNamespace }
  const request = new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  })
  try {
    return await accountsRoute(() => orders)(request, ctx)
  } catch (e) {
    if (e instanceof HttpError)
      return Response.json({ error: e.message }, { status: e.status })
    throw e
  }
}

describe('an empty account', () => {
  function withCreate() {
    const { dir, accounts } = fakeDirectory()
    const made: [string, string][] = []
    ;(dir as { createAccount: unknown }).createAccount = async (
      uid: string,
      name: string
    ) => {
      made.push([uid, name])
      return { id: 'cnew00', name, pending: true }
    }
    return { dir, accounts, made }
  }

  it('makes an account with no box, and the creator confirms by email', async () => {
    const { dir, made } = withCreate()
    const res = await call(dir, fakeOrders().orders, '/api/accounts', 'POST', {
      name: ' Acme  Labs ',
    })
    expect(res?.status).toBe(201)
    expect(await res?.json()).toEqual({
      id: 'cnew00',
      name: 'Acme Labs',
      pending: true,
    })
    expect(made).toEqual([['u-1', 'Acme Labs']])
  })

  it('refuses a bad name, other fields, other methods and a full owner', async () => {
    const { dir, accounts, made } = withCreate()
    const o = fakeOrders().orders
    expect(
      (await call(dir, o, '/api/accounts', 'POST', { name: '<b>' }))?.status
    ).toBe(400)
    expect(
      (
        await call(dir, o, '/api/accounts', 'POST', {
          name: 'Acme',
          sku: 'personal',
        })
      )?.status
    ).toBe(400)
    expect((await call(dir, o, '/api/accounts', 'GET'))?.status).toBe(405)
    for (let i = 0; i < MAX_OWNED; i++)
      accounts.push({
        id: `cown0${i}`,
        name: `A ${i}`,
        members: new Map([['u-1', 'owner']]),
      })
    expect(
      (await call(dir, o, '/api/accounts', 'POST', { name: 'Acme' }))?.status
    ).toBe(409)
    expect(made).toHaveLength(0)
    expect(
      (await call(null, o, '/api/accounts', 'POST', { name: 'Acme' }))?.status
    ).toBe(404)
  })
})

describe('a first box (its account is made when it is paid)', () => {
  const buy = {
    request_id: ORDER,
    sku: 'personal',
    agent_name: ' Acme helper ',
    account_name: ' Acme  Pty ',
  }

  it('lists products and starts checkout with the account name, and makes no account yet', async () => {
    const { dir, accounts } = fakeDirectory()
    const { orders, created } = fakeOrders()
    const list = await call(dir, orders, '/api/orders', 'GET')
    expect(await list?.json()).toEqual({
      products: [{ sku: 'personal', label: 'Personal' }],
    })
    const res = await call(dir, orders, '/api/orders', 'POST', buy)
    expect(res?.status).toBe(201)
    expect(await res?.json()).toEqual({
      order_id: ORDER,
    })
    expect(created).toEqual([
      {
        accountId: null,
        accountName: 'Acme Pty',
        uid: 'u-1',
        sku: 'personal',
        agentName: 'Acme helper',
        requestId: ORDER,
      },
    ])
    expect(accounts).toHaveLength(0)
    expect(res?.headers.get('cache-control')).toBe('no-store')
  })

  it('shows the buyer the order and its new account', async () => {
    const { dir } = fakeDirectory()
    const res = await call(
      dir,
      fakeOrders().orders,
      `/api/orders/${ORDER}`,
      'GET'
    )
    expect(await res?.json()).toEqual({ status: 'paid', account_id: 'c7k2mq' })
    expect(
      (await call(dir, fakeOrders().orders, '/api/orders/not-an-id', 'GET'))
        ?.status
    ).toBe(404)
  })

  it(`refuses a person who owns ${MAX_OWNED} accounts already`, async () => {
    const { dir, accounts } = fakeDirectory()
    for (let i = 0; i < MAX_OWNED; i++)
      accounts.push({
        id: `cown0${i}`,
        name: `A ${i}`,
        members: new Map([['u-1', 'owner']]),
      })
    accounts.push({
      id: 'cteam0',
      name: 'Team',
      members: new Map([['u-2', 'owner']]),
    })
    const { orders, created } = fakeOrders()
    expect((await call(dir, orders, '/api/orders', 'POST', buy))?.status).toBe(
      409
    )
    expect(created).toHaveLength(0)
  })

  it('does not count accounts the caller only belongs to', async () => {
    const { dir, accounts } = fakeDirectory()
    for (let i = 0; i < MAX_OWNED; i++)
      accounts.push({
        id: `cmem0${i}`,
        name: `A ${i}`,
        members: new Map([['u-1', 'member']]),
      })
    const res = await call(dir, fakeOrders().orders, '/api/orders', 'POST', buy)
    expect(res?.status).toBe(201)
  })

  it.each([
    [{ sku: 'personal', agent_name: 'Acme' }],
    [{ sku: 'personal', agent_name: 'Acme', account_name: '' }],
    [{ sku: 'personal', agent_name: 'Acme', account_name: 'x'.repeat(61) }],
    [{ sku: 'personal', agent_name: 'Acme', account_name: '<script>' }],
    [{ sku: 'personal', agent_name: 'bad;name', account_name: 'Acme' }],
    [{ agent_name: 'Acme', account_name: 'Acme' }],
    [{ ...{ sku: 'personal', agent_name: 'A', account_name: 'A' }, id: 'c1' }],
    [['Acme']],
  ])('refuses %j', async (input) => {
    const { dir } = fakeDirectory()
    const { orders, created } = fakeOrders()
    const res = await call(dir, orders, '/api/orders', 'POST', input)
    expect(res?.status).toBe(400)
    expect(created).toHaveLength(0)
  })

  it('answers 404 "not connected" without the Keycloak directory', async () => {
    const res = await call(
      null,
      fakeOrders().orders,
      '/api/orders',
      'POST',
      buy
    )
    expect(res?.status).toBe(404)
    expect(await res?.json()).toEqual({ error: 'not connected' })
  })

  it('leaves other paths alone', async () => {
    const { dir } = fakeDirectory()
    const { orders } = fakeOrders()
    expect(await call(dir, orders, '/api/team', 'GET')).toBeNull()
    expect((await call(dir, orders, '/api/orders', 'PUT', buy))?.status).toBe(
      405
    )
  })
})

describe('orders bound to an account', () => {
  function withRole(role: Role) {
    const d = fakeDirectory()
    d.accounts.push({
      id: 'c7k2mq',
      name: 'Acme',
      members: new Map([['u-1', role]]),
    })
    return { ...d, ...fakeOrders() }
  }
  const buy = {
    request_id: ORDER,
    sku: 'personal',
    agent_name: ' Acme helper ',
  }

  it('lets the Owner list products and buy, bound to the account and the buyer', async () => {
    const { dir, orders, created } = withRole('owner')
    const list = await call(dir, orders, '/api/accounts/c7k2mq/orders', 'GET')
    expect(await list?.json()).toEqual({
      products: [{ sku: 'personal', label: 'Personal' }],
    })
    const res = await call(
      dir,
      orders,
      '/api/accounts/c7k2mq/orders',
      'POST',
      buy
    )
    expect(res?.status).toBe(201)
    expect(await res?.json()).toEqual({
      order_id: ORDER,
    })
    expect(created).toEqual([
      {
        accountId: 'c7k2mq',
        uid: 'u-1',
        sku: 'personal',
        agentName: 'Acme helper',
        requestId: ORDER,
      },
    ])
  })

  it('names the agent from the short list when the buyer does not, the same name on a retry', async () => {
    const { dir, orders, created } = withRole('owner')
    const unnamed = { request_id: ORDER, sku: 'personal' }
    for (let i = 0; i < 2; i++)
      expect(
        (
          await call(
            dir,
            orders,
            '/api/accounts/c7k2mq/orders',
            'POST',
            unnamed
          )
        )?.status
      ).toBe(201)
    expect(
      (created as { agentName: string }[]).map((o) => o.agentName)
    ).toEqual(['Shelly', 'Shelly'])
  })

  it.each(['admin', 'member'] as Role[])(
    'refuses a %s with 403',
    async (role) => {
      const { dir, orders, created } = withRole(role)
      for (const method of ['GET', 'POST'])
        expect(
          (await call(dir, orders, '/api/accounts/c7k2mq/orders', method, buy))
            ?.status
        ).toBe(403)
      expect(created).toHaveLength(0)
    }
  )

  it('answers 404 for an account the caller is not in', async () => {
    const { dir, orders, created } = withRole('owner')
    for (const path of [
      '/api/accounts/czzzzz/orders',
      '/api/accounts/not-an-id/orders',
    ])
      expect((await call(dir, orders, path, 'POST', buy))?.status).toBe(404)
    expect(
      (await call(dir, orders, `/api/accounts/czzzzz/orders/${ORDER}`, 'GET'))
        ?.status
    ).toBe(404)
    expect(created).toHaveLength(0)
  })

  it.each([
    [{ sku: 'personal' }],
    [{ sku: 'personal', agent_name: 'bad;name' }],
    [{ sku: 'personal', agent_name: 'x'.repeat(41) }],
    [{ agent_name: 'Acme' }],
    [{ sku: 'personal', agent_name: 'Acme', price_id: 'price_x' }],
  ])('refuses %j', async (input) => {
    const { dir, orders, created } = withRole('owner')
    const res = await call(
      dir,
      orders,
      '/api/accounts/c7k2mq/orders',
      'POST',
      input
    )
    expect(res?.status).toBe(400)
    expect(created).toHaveLength(0)
  })

  it('shows any member the status of the account order', async () => {
    const { dir, orders } = withRole('member')
    const res = await call(
      dir,
      orders,
      `/api/accounts/c7k2mq/orders/${ORDER}`,
      'GET'
    )
    expect(await res?.json()).toEqual({ status: 'pending' })
  })

  it('passes on a checkout refusal', async () => {
    const { dir, orders } = withRole('owner')
    orders.create = async () => {
      throw new Rejection(503, 'Test checkout is not configured')
    }
    const res = await call(
      dir,
      orders,
      '/api/accounts/c7k2mq/orders',
      'POST',
      buy
    )
    expect(res?.status).toBe(503)
  })
})

describe('handleAccounts with no checkout bindings', () => {
  it('fails closed with 503 when the Owner tries to buy', async () => {
    const d = fakeDirectory()
    d.accounts.push({
      id: 'c7k2mq',
      name: 'Acme',
      members: new Map([['u-1', 'owner']]),
    })
    const url = new URL('https://platform.example/api/accounts/c7k2mq/orders')
    const res = await handleAccounts(new Request(url), {
      url,
      identity,
      dir: d.dir,
      claws: {} as KVNamespace,
    })
    expect(res?.status).toBe(503)
  })
})

describe('accountName', () => {
  it('keeps letters of any language and plain punctuation', () => {
    expect(accountName('Café Zoë & Co.')).toBe('Café Zoë & Co.')
    expect(accountName('株式会社')).toBe('株式会社')
    expect(accountName(42)).toBeNull()
  })
})

describe('private payment resume authority', () => {
  it.each(['member', 'admin', 'owner'] as Role[])(
    'checks the current %s role, unlike member-visible status',
    async (role) => {
      const { dir, accounts } = fakeDirectory()
      accounts.push({
        id: 'c7k2mq',
        name: 'Example',
        members: new Map([['u-1', role]]),
      })
      const { orders } = fakeOrders()
      const path = '/api/accounts/c7k2mq/orders/' + ORDER
      const status = await call(dir, orders, path, 'GET')
      expect(status?.status).toBe(200)
      expect(JSON.stringify(await status?.json())).not.toContain(
        'synthetic-private'
      )
      const res = await call(dir, orders, path + '/session', 'POST', {})
      expect(res?.status).toBe(role === 'owner' ? 200 : 403)
      if (role === 'owner') {
        expect(await res?.json()).toMatchObject({ state: 'embedded' })
        expect(res?.headers.get('cache-control')).toBe('no-store')
        accounts[0].members.set('u-1', 'member')
        expect(
          (await call(dir, orders, path + '/session', 'POST', {}))?.status
        ).toBe(403)
      }
      expect((await call(dir, orders, path + '/session', 'GET'))?.status).toBe(
        405
      )
    }
  )
  it('uses the exact first buyer seam, rejects unknown IDs, and redacts provider errors', async () => {
    const { dir } = fakeDirectory(),
      { orders } = fakeOrders()
    const seen: unknown[] = []
    orders.resume = async (...args) => {
      seen.push(args)
      return { state: 'complete' }
    }
    expect(
      (await call(dir, orders, '/api/orders/' + ORDER + '/session', 'POST', {}))
        ?.status
    ).toBe(200)
    expect(seen).toEqual([['u-1', ORDER, undefined]])
    expect(
      (await call(dir, orders, '/api/orders/bad/session', 'POST', {}))?.status
    ).toBe(404)
    orders.resume = async () => {
      throw new Error('secret provider payload')
    }
    const res = await call(
      dir,
      orders,
      '/api/orders/' + ORDER + '/session',
      'POST',
      {}
    )
    expect(res?.status).toBe(503)
    expect(JSON.stringify(await res?.json())).not.toContain(
      'secret provider payload'
    )
  })
})
