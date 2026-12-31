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
const credit = {
  account: 'c7k2mq',
  order: crypto.randomUUID(),
  quote: 'a'.repeat(64),
  server: 'Vultr test',
  hourlyE8: 2000000000,
  backupHourlyE8: 2000000,
  availableE8: 1000000000,
  minutes: 30,
  expires: Date.now() + 600000,
  state: 'offered',
  name: null,
  backups: false,
}
it('starts with backups off and checks the combined credit hold before ordering', async () => {
  const orders: unknown[] = []
  let accepted = false
  vi.stubGlobal('fetch', async (_: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      orders.push(JSON.parse(String(init.body)))
      throw Error('lost reply')
    }
    return Response.json({
      products: [],
      credit: accepted
        ? { ...credit, state: 'requested', name: 'Nova' }
        : credit,
    })
  })
  const screen = await renderRoute('/accounts/c7k2mq/buy', { me })
  const buy = screen.getByRole('button', {
    name: 'Reserve credits and create agent',
  })
  await screen.getByLabelText('Agent name').fill('Nova')
  await expect.element(buy).toBeEnabled()
  const checkbox = screen.getByRole('checkbox', { name: /Add backups/ })
  await expect.element(checkbox).not.toBeChecked()
  await checkbox.click()
  await expect.element(buy).toBeDisabled()
  await checkbox.click()
  await buy.click()
  await expect
    .element(screen.getByText(/could not confirm your order/))
    .toBeVisible()
  accepted = true
  await screen.getByRole('button', { name: 'Check status' }).click()
  await expect
    .element(screen.getByText(/Checking credits for this order/))
    .toBeVisible()
  expect(orders).toEqual([
    {
      sku: 'dev-credit',
      request_id: credit.order,
      agent_name: 'Nova',
      backups: false,
      quote_id: credit.quote,
    },
  ])
})

it('shows an existing PAYG order without creating another identity', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      products: [],
      credit: { ...credit, state: 'requested', name: 'Nova' },
    })
  )
  const s = await renderRoute('/create-agent', {
    me: { ...me, payAsYouGo: true },
  })
  await expect
    .element(s.getByText(/Checking credits for this order/))
    .toBeVisible()
  expect(s.getByRole('dialog').elements()).toHaveLength(0)
})
it('keeps a new order below A$10 out of checkout and offers a card top-up', async () => {
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(
      url.endsWith('/topups')
        ? { packs: [{ sku: 'starter', label: 'Starter', price_cents: 1000 }] }
        : {
            products: [],
            credit: { ...credit, availableE8: 999999999, hourlyE8: 100000 },
          }
    )
  )
  const s = await renderRoute('/create-agent', {
    me: { ...me, payAsYouGo: true },
    claws: [],
  })
  await s.getByLabelText('Display name').fill('Scout')
  await s.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect
    .element(
      s.getByRole('button', { name: 'Reserve credits and create agent' })
    )
    .toBeDisabled()
  await expect
    .element(s.getByRole('button', { name: 'Add credits' }))
    .toBeVisible()
  await s.getByRole('button', { name: 'Local', exact: true }).click()
  await expect.element(s.getByText('Windows PC · x64')).toBeVisible()
  expect(s.getByRole('radio', { name: 'Linux' }).elements()).toHaveLength(0)
})
