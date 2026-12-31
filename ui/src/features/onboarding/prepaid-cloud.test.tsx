import { renderRoute } from '@/test/render-route'
import { afterEach, expect, it, vi } from 'vitest'

const me = {
  email: 'jordan@acme.example',
  name: 'jordan',
  accountsUrl: null,
  accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
}

afterEach(() => {
  sessionStorage.removeItem('purchase-intent')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const prepaid = {
  account: 'c7k2mq',
  order: '0b0e7d3c-1111-4222-8333-444455556666',
  hourlyE8: 10000000,
  holdE8: 20000000,
  expires: Date.now() + 3300000,
}
it('presents one sandbox top-up and cannot redirect to another site', async () => {
  const purchases: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      purchases.push(JSON.parse(String(init.body)))
      return Response.json({
        order_id: prepaid.order,
        url: 'https://example.com/',
      })
    }
    return Response.json({
      products: [],
      prepaid: { ...prepaid, state: 'offer' },
    })
  })
  const screen = await renderRoute('/accounts/c7k2mq/buy', { me })
  await expect.element(screen.getByText('Pay as you go')).toBeVisible()
  await expect.element(screen.getByText(/If GST is A\$1.82/)).toBeVisible()
  const pay = screen.getByRole('button', {
    name: 'Pay A$20 in Stripe test mode',
  })
  await expect.element(pay).toBeDisabled()
  const field = screen.getByLabelText('Agent name')
  await field.fill('Sam.Bot')
  await expect.element(pay).toBeDisabled()
  await expect.element(screen.getByText(/up to 40 characters/)).toBeVisible()
  expect(purchases).toEqual([])
  await field.fill('Beacon')
  await pay.click()
  await expect
    .element(screen.getByText(/could not confirm checkout/))
    .toBeVisible()
  expect(purchases).toEqual([
    { sku: 'prepaid-sandbox', agent_name: 'Beacon', request_id: prepaid.order },
  ])
})
it('shows the actual net credit and progress without another payment action', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      products: [],
      prepaid: {
        ...prepaid,
        state: 'building',
        name: 'Beacon',
        stage: 4,
        creditedCents: 1818,
      },
    })
  )
  const screen = await renderRoute('/accounts/c7k2mq/buy', { me })
  await expect.element(screen.getByText(/Step 4 of 9/)).toBeVisible()
  await expect.element(screen.getByText(/Credits added.*18\.18/)).toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: /Pay A/ }))
    .not.toBeInTheDocument()
})

it('resumes only the existing order after a lost redirect', async () => {
  const calls: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      calls.push(JSON.parse(String(init.body)))
      return new Response(null, { status: 409 })
    }
    return Response.json({
      products: [],
      prepaid: { ...prepaid, state: 'resume', name: 'Beacon' },
    })
  })
  const s = await renderRoute('/accounts/c7k2mq/buy', { me })
  await expect.element(s.getByLabelText('Agent name')).toBeDisabled()
  await s.getByRole('button', { name: 'Check and resume checkout' }).click()
  await expect.element(s.getByText(/could not confirm checkout/)).toBeVisible()
  expect(calls).toEqual([
    { sku: 'prepaid-sandbox', request_id: prepaid.order, agent_name: 'Beacon' },
  ])
})

it('starts the scoped prepaid offer from Create agent with the chosen name', async () => {
  const purchases: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      purchases.push([url, JSON.parse(String(init.body))])
      return Response.json({
        order_id: prepaid.order,
        url: 'https://example.com/',
      })
    }
    return Response.json({
      products: [],
      prepaid: { ...prepaid, state: 'offer' },
    })
  })
  const screen = await renderRoute('/create-agent', {
    me: { ...me, payAsYouGo: true },
    claws: [],
  })
  await screen.getByLabelText('Display name').fill('Beacon')
  await screen.getByRole('button', { name: 'Continue', exact: true }).click()
  const pay = screen.getByRole('button', {
    name: 'Pay A$20 in Stripe test mode',
  })
  await expect.element(pay).toBeEnabled()
  expect(purchases).toEqual([])
  await pay.click()
  await expect
    .element(screen.getByText(/could not confirm checkout/))
    .toBeVisible()
  expect(purchases).toEqual([
    [
      '/api/accounts/c7k2mq/orders',
      {
        sku: 'prepaid-sandbox',
        agent_name: 'Beacon',
        request_id: prepaid.order,
      },
    ],
  ])
})
