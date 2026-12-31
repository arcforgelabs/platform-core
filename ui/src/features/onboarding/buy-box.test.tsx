import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

vi.mock('@/lib/console-preview', () => ({ consolePreview: true }))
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

describe('Create an agent', () => {
  it('keeps the draft through template browsing and funding review, and clears it on account switch', async () => {
    const entry = {
      id: '@openclaw/web-evidence-researcher',
      name: 'Web evidence researcher',
      version: '0.1.5',
      categories: ['research'],
      publisher: 'OpenClaw',
      summary: 'Check sources',
    }
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes('clawhub-templates')
        ? Response.json(
            url.includes('?')
              ? { template: { ...entry, usable: true } }
              : { templates: [entry] }
          )
        : Response.json({}, { status: 404 })
    )
    const s = await renderRoute('/create-agent', {
      claws: [],
      me: {
        ...me,
        accounts: [
          ...me.accounts,
          { id: 'cz9x90', name: 'Studio', role: 'owner' },
        ],
      },
    })
    const modal = page.getByRole('dialog')
    const button = (name: string) =>
      modal.getByRole('button', { name, exact: true })
    await modal.getByLabelText('Display name').fill('Nova')
    await button('blue').click()
    await expect.element(button('blue')).toHaveAttribute('aria-pressed', 'true')
    await button('Browse templates').click()
    await s
      .getByRole('searchbox', { name: 'Search templates' })
      .fill('research')
    await s.getByText('Web evidence researcher').click()
    await expect
      .element(s.getByRole('button', { name: 'Use template' }))
      .toBeEnabled()
    await s.getByRole('button', { name: 'Use template' }).click()
    await button('Create').click()
    await expect.element(s.getByRole('heading', { name: 'Nova' })).toBeVisible()
    await s.getByRole('button', { name: 'Edit identity' }).click()
    await expect
      .element(modal.getByLabelText('Display name'))
      .toHaveValue('Nova')
    await button('Cancel').click()
    await expect.element(s.getByRole('heading', { name: 'Nova' })).toBeVisible()
    expect(
      page.getByRole('combobox', { name: 'Account' }).elements()
    ).toHaveLength(0)
    await s.getByRole('button', { name: 'Open navigation' }).click()
    await s.getByRole('button', { name: 'Acme', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Studio' }).click()
    await expect.element(modal.getByLabelText('Display name')).toHaveValue('')
    await button('Cancel').click()
    await expect.poll(() => s.router.state.location.pathname).toBe('/agents')
  })

  it.each([true, false])(
    'recovers a named checkout after a lost response with the plan on sale = %s',
    async (onSale) => {
      const request = '627b9681-2038-41f5-a9c4-7149cb02e752'
      sessionStorage.setItem(
        'purchase-intent',
        JSON.stringify({
          selection: JSON.stringify(['c7k2mq', 'personal', null, 'Barnacle']),
          request,
        })
      )
      const send = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('/session'))
          return Response.json({ state: 'complete' })
        if (init?.method === 'POST')
          return Response.json({
            order_id: '0b0e7d3c-1111-4222-8333-444455556666',
          })
        return Response.json({
          products: [
            { sku: 'personal', label: 'Personal', on_sale: onSale },
            ...(!onSale ? [{ sku: 'team', label: 'Team' }] : []),
          ],
        })
      })
      vi.stubGlobal('fetch', send)
      const screen = await renderRoute('/accounts/c7k2mq/buy', { me })
      await expect
        .element(screen.getByLabelText('Agent name (optional)'))
        .toHaveValue('Barnacle')
      if (!onSale)
        await expect
          .element(screen.getByRole('button', { name: 'Continue to payment' }))
          .toBeDisabled()
      await screen
        .getByRole('button', {
          name: onSale ? 'Continue to payment' : 'Resume previous checkout',
        })
        .click()
      await expect
        .poll(
          () =>
            send.mock.calls.find(([, init]) => init?.method === 'POST')?.[1]
              ?.body
        )
        .toBe(
          JSON.stringify({
            sku: 'personal',
            agent_name: 'Barnacle',
            request_id: request,
          })
        )
    }
  )

  it('shows one compute estimate, credits and an amount preview without opening checkout', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push((init?.method ?? 'GET') + ' ' + url)
      const base = {
        accountId: 'c7k2mq',
        currency: 'AUD',
        revision: '1',
        asOf: Date.now() - 1000,
        expiresAt: Date.now() + 60000,
      }
      if (url.endsWith('/funding'))
        return Response.json({
          ...base,
          state: 'verified',
          purchaseOptions: {
            presetsCents: [2000, 5000, 10000],
            minimumCents: 500,
            maximumCents: 100000,
            feeBps: 1500,
          },
          prepaidE8: 2000000000,
          heldE8: 200000000,
          settledNotPostedE8: 100000000,
          availableE8: 1700000000,
        })
      if (url.endsWith('/compute-estimate'))
        return Response.json({
          ...base,
          state: 'quoted',
          unit: 'hour',
          monthlyHours: 730,
          hourlyE8: 10000000,
          minimumHoldE8: 10000000,
          region: 'test',
          sku: 'compute',
          supplierPriceVersion: '1',
          fxVersion: '1',
        })
      return Response.json({}, { status: 404 })
    })
    const s = await renderRoute('/accounts/c7k2mq/buy', { me, claws: [] })
    const create = page.getByRole('button', { name: 'Create', exact: true })
    await expect.element(create).toBeDisabled()
    await page.getByLabelText('Display name').fill('Scout')
    await create.click()

    await expect.element(s.getByText('A$73.00')).toBeVisible()
    await expect.element(s.getByText('A$17.00')).toBeVisible()
    expect(s.getByText('Choose a plan').elements()).toHaveLength(0)
    await expect.element(s.getByText('Credits to add')).toBeVisible()
    expect(
      s
        .getByText(/Prepaid|On hold|Unposted|Preview only|Fund account/)
        .elements()
    ).toHaveLength(0)
    await s.getByRole('button', { name: 'A$20' }).click()
    await expect.element(s.getByText('A$23.00')).toBeVisible()
    await s.getByRole('button', { name: 'Custom' }).click()
    await s.getByLabelText(/Amount in AUD/).fill('4.99')
    await expect.element(s.getByRole('alert')).toBeVisible()
    await s.getByLabelText(/Amount in AUD/).fill('10')
    await expect.element(s.getByText('A$11.50')).toBeVisible()
    expect(
      calls.some(
        (c) =>
          c.startsWith('POST') || c.includes('/orders') || c.includes('/topups')
      )
    ).toBe(false)
  })
  it.each([
    ['verified', 'A$0.00'],
    ['pending', 'Pending'],
    ['expired', 'Unavailable'],
    ['inconsistent', 'Unavailable'],
    ['mismatched', 'Unavailable'],
  ])('distinguishes %s funding from missing data', async (state, result) => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/funding')
        ? Response.json({
            accountId: state === 'mismatched' ? 'cz9x90' : 'c7k2mq',
            currency: 'AUD',
            revision: '1',
            asOf: Date.now() - 2000,
            expiresAt: Date.now() + (state === 'expired' ? -1 : 60000),
            state: state === 'pending' ? 'pending' : 'verified',
            prepaidE8: 0,
            heldE8: 0,
            settledNotPostedE8: 0,
            availableE8: state === 'inconsistent' ? 200 : 0,
          })
        : Response.json({}, { status: 404 })
    )
    const s = await renderRoute('/create-agent', { me, claws: [] })
    const create = page.getByRole('button', { name: 'Create', exact: true })
    await expect.element(create).toBeDisabled()
    await page.getByLabelText('Display name').fill('Scout')
    await create.click()

    await expect
      .poll(() => s.getByText(result, { exact: true }).elements().length)
      .toBe(result === 'Unavailable' ? 2 : 1)
    await expect
      .element(s.getByRole('button', { name: 'Create agent', exact: true }))
      .toBeDisabled()
  })
  it('keeps placement available when the Cloud estimate cannot load', async () => {
    vi.stubGlobal('fetch', async () => Response.json({}, { status: 503 }))
    const s = await renderRoute('/create-agent', { me, claws: [] })
    await page.getByLabelText('Display name').fill('Scout')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await s.getByRole('button', { name: 'Local', exact: true }).click()
    await expect
      .element(s.getByLabelText('Agent name', { exact: true }))
      .toHaveValue('Scout')
    await expect
      .element(s.getByRole('button', { name: 'Download setup' }))
      .toBeEnabled()
  })
  it.each([403, 404, 503])(
    'does not infer funds or a quote on %s',
    async (status) => {
      vi.stubGlobal('fetch', async () => Response.json({}, { status }))
      const s = await renderRoute('/create-agent', { me, claws: [] })
      const create = page.getByRole('button', { name: 'Create', exact: true })
      await expect.element(create).toBeDisabled()
      await page.getByLabelText('Display name').fill('Scout')
      await create.click()

      await expect.element(s.getByText('Estimated monthly cost')).toBeVisible()
      await expect
        .poll(
          () => s.getByText('Unavailable', { exact: true }).elements().length
        )
        .toBe(status === 403 ? 1 : 2)
      expect(s.getByText('A$0.00').elements()).toHaveLength(0)
    }
  )
})
