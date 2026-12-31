import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { demoUsage } from '@/lib/demo-data'

describe('Usage page', () => {
  it('leads with the included plan used, breakdown on a tap', async () => {
    const s = await renderRoute('/usage', { usage: demoUsage })
    await expect.element(s.getByText('$42.10')).toBeVisible()
    await expect.element(s.getByText('of $100.00 used')).toBeVisible()
    await expect
      .element(s.getByRole('meter', { name: 'Included plan used' }))
      .toHaveAttribute('aria-valuenow', '42')
    await expect.element(s.getByText('Sam Ortiz')).not.toBeInTheDocument()

    await userEvent.click(s.getByRole('button', { name: 'Breakdown' }))
    await expect.element(s.getByText('Sam Ortiz')).toBeVisible()
  })
})

describe('Usage page before usage is connected', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows the exact wallet hold without offering another purchase', async () => {
    const accountId = 'c7k2mq'
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/statement'))
        return Response.json({ state: 'wallet', accountId })
      if (url.endsWith('/funding'))
        return Response.json({
          state: 'verified',
          accountId,
          currency: 'AUD',
          revision: '1',
          asOf: Date.now() - 10,
          expiresAt: Date.now() + 25000,
          prepaidE8: 1000000000,
          heldE8: 51,
          settledNotPostedE8: 0,
          availableE8: 999999949,
        })
      return Response.json({}, { status: 404 })
    })
    const s = await renderRoute('/billing', {
      claws: [],
      me: {
        email: 'owner@example.test',
        accounts: [{ id: accountId, role: 'owner', name: 'Acme' }],
      },
    })
    await expect.element(s.getByText('A$9.99999949')).toBeVisible()
    await expect.element(s.getByText('Reserved A$0.00000051')).toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Add credits' }))
      .not.toBeInTheDocument()
  })

  it('shows sandbox credits and paid invoices without a sample card', async () => {
    const accountId = 'c7k2mq'
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/billing/statement'))
        return Response.json({
          state: 'observed',
          accountId,
          sandbox: true,
          profile: null,
          currency: 'AUD',
          prepaidAudMinor: 8899.765694,
          latestInvoicesPaidMinor: 5500,
          latestInvoicesCreditAppliedMinor: 0,
          periods: [],
          nextCursor: null,
          invoices: [
            {
              id: 'TEST-1',
              reference: 'TEST-1',
              status: 'paid',
              issuedAt: Date.now(),
              currency: 'AUD',
              totalMinor: 5500,
              paidMinor: 5500,
              hosted: false,
            },
          ],
        })
      if (url.endsWith('/topups'))
        return Response.json({
          packs: [
            { sku: 'credits-face-50', label: 'Credits', price_cents: 5000 },
          ],
        })
      return Response.json({}, { status: 404 })
    })
    const s = await renderRoute('/billing', {
      claws: [],
      me: {
        email: 'owner@example.test',
        accounts: [
          { id: accountId, role: 'owner', name: 'Acme' },
          { id: 'c9zzzz', role: 'owner', name: 'Beta' },
        ],
      },
    })
    await expect
      .element(s.getByText(/Stripe and Metronome sandbox/))
      .toBeVisible()
    await expect.element(s.getByText('A$89.00')).toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Add credits' }))
      .toBeVisible()
    await expect
      .element(s.getByRole('heading', { name: 'Payment details' }))
      .not.toBeInTheDocument()
    const invoice = s.getByRole('row').filter({ hasText: 'TEST-1' })
    await expect.element(invoice).toHaveTextContent('Credits')
    await expect.element(invoice).toHaveTextContent('A$55.00')
  })

  it('never reports zero when spend is unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({}, { status: 404 }))
    )
    const s = await renderRoute('/usage', { claws: [] })
    await expect
      .element(s.getByText('Organisation spend is available to owners.'))
      .toBeVisible()
    expect(s.getByRole('meter').elements()).toHaveLength(0)
  })
  it('never substitutes another owned organisation for the sidebar account', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      requests.push(url)
      return Response.json({}, { status: 404 })
    })
    const s = await renderRoute('/usage', {
      claws: [],
      me: {
        email: 'member@example.test',
        accounts: [
          { id: 'c7k2mq', role: 'member', name: 'Acme' },
          { id: 'c9zzzz', role: 'owner', name: 'Other Co' },
        ],
      },
    })
    await expect
      .element(s.getByText('Organisation spend is available to owners.'))
      .toBeVisible()
    expect(requests.some((url) => url.includes('/accounts/c9zzzz/'))).toBe(
      false
    )
    await s.router.navigate({ to: '/usage', search: { account: 'c9zzzz' } })
    await expect
      .poll(() =>
        requests.some((url) => url.includes('/accounts/c9zzzz/billing/usage'))
      )
      .toBe(true)
  })
  it('updates an open owner page and its statement after usage changes', async () => {
    const accountId = 'c7k2mq'
    let reads = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('/billing/usage?')) {
        reads++
        return Response.json({
          version: 1,
          accountId,
          currency: 'AUD',
          timeZone: 'UTC',
          through: Date.now(),
          nextCursor: null,
          days: [
            {
              date: new Date().toISOString().slice(0, 10),
              computersMinor: null,
              backupsMinor: null,
              tokensMinor: reads === 1 ? 10 : 15,
              tokenUnits: reads * 100,
              pending: reads === 1,
            },
          ],
        })
      }
      if (url.endsWith('/billing/statement'))
        return Response.json({
          state: 'observed',
          profile: null,
          accountId,
          currency: 'AUD',
          prepaidAudMinor: reads < 2 ? 990 : 985,
          latestInvoicesPaidMinor: 0,
          latestInvoicesCreditAppliedMinor: 0,
          periods: [],
          invoices: [],
          nextCursor: null,
        })
      return Response.json({}, { status: 404 })
    })
    const s = await renderRoute('/usage', {
      claws: [],
      me: {
        email: 'owner@example.test',
        accounts: [{ id: accountId, role: 'owner', name: 'Acme' }],
      },
    })
    await expect.element(s.getByText('A$9.90')).toBeVisible()
    await expect.element(s.getByText('A$9.85'), { timeout: 9000 }).toBeVisible()
    await expect.element(s.getByRole('cell', { name: '$0.15' })).toBeVisible()
  }, 15000)
  it('reads recorded days for the selected period and account', async () => {
    const paths: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      paths.push(url)
      return url === '/api/usage' || url.includes('/billing/')
        ? Response.json({}, { status: 404 })
        : Response.json({
            currency: 'AUD',
            days: [{ date: '2026-11-15', computerCents: 1050, pending: true }],
            more: false,
          })
    })
    const s = await renderRoute('/usage', {
      claws: [],
      me: {
        email: 'owner@example.test',
        accounts: [
          { id: 'c7k2mq', role: 'owner', name: 'Acme' },
          { id: 'c9zzzz', role: 'owner', name: 'Other Co' },
        ],
      },
    })
    await expect
      .element(s.getByRole('definition').filter({ hasText: '$10.50' }))
      .toHaveTextContent('$10.50')
    expect(
      s.getByRole('combobox', { name: 'Organisation' }).elements()
    ).toHaveLength(0)
    await s.getByRole('button', { name: /Spend period/ }).click()
    await page.getByRole('button', { name: 'Last 7 days' }).click()
    await expect
      .poll(() => paths)
      .toContain('/api/accounts/c7k2mq/spend?range=7')
  })
  it('separates pending, unavailable and zero spend and opens only the account invoice route', async () => {
    const accountId = 'c7k2mq'
    const now = Date.UTC(2026, 11, 1)
    const purchases: unknown[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/accounts/c7k2mq/topups') {
        if (init?.method === 'POST') {
          purchases.push(JSON.parse(String(init.body)))
          return Response.json({
            url: 'https://checkout.stripe.com.example.test/',
          })
        }
        return Response.json({
          packs: [{ sku: 'small', label: 'Starter', price_cents: 2500 }],
        })
      }
      if (url.endsWith('/billing/statement'))
        return Response.json({
          state: 'observed',
          profile: {
            name: 'Acme',
            email: 'owner@example.test',
            country: 'AU',
            card: {
              brand: 'Visa',
              last4: '4242',
              expMonth: 5,
              expYear: 2031,
              createdAt: now,
            },
            canUpdate: true,
          },
          accountId,
          currency: 'AUD',
          prepaidAudMinor: 9900,
          latestInvoicesPaidMinor: 8500,
          latestInvoicesCreditAppliedMinor: 500,
          periods: [{ orderId: 'order-a', paidThrough: now, paidMinor: 8500 }],
          invoices: [
            {
              id: 'in_1',
              reference: 'INV-1',
              status: 'paid',
              issuedAt: now,
              currency: 'AUD',
              totalMinor: 9000,
              paidMinor: 8500,
              hosted: true,
            },
          ],
          nextCursor: null,
        })
      if (url.includes('/billing/usage?'))
        return Response.json({
          version: 1,
          accountId,
          currency: 'AUD',
          timeZone: 'UTC',
          through: now,
          nextCursor: null,
          days: [
            {
              date: '2026-11-30',
              computersMinor: 500,
              tokensMinor: null,
              backupsMinor: 0.015,
              accessMinor: 120,
              meters: [
                { meter: 'access_seat', quantity: 1, cost: 120 },
                { meter: 'vultr_hour', quantity: 2, cost: 500 },
                { meter: 'r2_gb_month', quantity: 3, cost: 0.01 },
                { meter: 'r2_class_a', quantity: 12, cost: 0.005 },
              ],
              pending: true,
            },
          ],
        })
      return Response.json({}, { status: 404 })
    })
    const s = await renderRoute('/usage', {
      claws: [],
      me: {
        email: 'owner@example.test',
        accounts: [{ id: accountId, role: 'owner', name: 'Acme' }],
      },
    })

    await expect
      .element(s.getByRole('definition').filter({ hasText: 'Unavailable' }))
      .toBeVisible()
    await expect
      .element(s.getByRole('definition').filter({ hasText: '$0.00' }))
      .toBeVisible()
    expect(s.getByText(/AUD excluding GST/).elements()).toHaveLength(0)
    await expect.element(s.getByText('(day pending)').first()).toBeVisible()
    await expect
      .element(s.getByRole('row').filter({ hasText: 'Cloud hosting' }))
      .toHaveTextContent('2 h')
    await expect
      .element(s.getByRole('term').filter({ hasText: 'Tokens' }))
      .toBeVisible()
    await expect
      .element(s.getByRole('row').filter({ hasText: 'Cloud hosting' }))
      .toHaveTextContent('Arc Forge PAYG')
    await expect
      .element(s.getByRole('row').filter({ hasText: 'Users' }))
      .toHaveTextContent('Arc Forge PAYG')
    await s.getByRole('button', { name: 'Filter usage events' }).click()
    await userEvent.keyboard('{End}{ArrowRight}')
    await expect
      .element(page.getByRole('menuitemradio', { name: 'Backups' }))
      .toBeVisible()
    const backupOption = page
      .getByRole('menuitemradio', { name: 'Backups' })
      .element() as HTMLElement
    backupOption.focus()
    await userEvent.keyboard('{Enter}')
    await s.getByRole('button', { name: /Event date range/ }).click()
    await page.getByRole('button', { name: 'Last 7 days' }).click()
    await expect
      .element(s.getByRole('row').filter({ hasText: 'Backups' }))
      .toBeVisible()
    expect(
      s.getByRole('row').filter({ hasText: 'Cloud hosting' }).elements()
    ).toHaveLength(0)
    await s.getByRole('button', { name: 'Usage event options' }).click()
    const csv = page.getByRole('menuitem', { name: 'Export CSV' })
    await expect.element(csv).toHaveAttribute('download', 'usage.csv')
    expect(
      decodeURIComponent(csv.element().getAttribute('href') ?? '')
    ).toContain('Arc Forge PAYG,Backups,,,0.00015000')
    await userEvent.keyboard('{Escape}')
    await s.getByRole('combobox', { name: 'Interval' }).selectOptions('Week')
    await expect.element(s.getByText('Spend per week')).toBeVisible()
    await s.unmount()
    const billing = await renderRoute('/billing', {
      claws: [],
      me: {
        email: 'owner@example.test',
        accounts: [
          { id: accountId, role: 'owner', name: 'Acme' },
          { id: 'c9zzzz', role: 'owner', name: 'Beta' },
        ],
      },
    })
    await expect
      .element(billing.getByRole('link', { name: 'View invoice INV-1' }))
      .toHaveAttribute('href', '/api/accounts/c7k2mq/billing/statement/in_1')
    await expect
      .element(billing.getByRole('button', { name: 'Add payment method' }))
      .toBeVisible()
    await expect.element(billing.getByText('Visa •••• 4242')).toBeVisible()
    await expect
      .element(billing.getByText(/Expires 05\/2031.*Created 1 Dec 2026/))
      .toBeVisible()
    await expect
      .element(billing.getByRole('region', { name: 'Pay as you go' }))
      .toHaveTextContent('A$10')
    await billing.getByRole('button', { name: 'Add credits' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add credits' })
    await expect.element(dialog.getByText('A$25.00')).toBeVisible()
    expect(purchases).toEqual([])
    await dialog.getByRole('button', { name: 'Continue to Stripe' }).click()
    await expect
      .element(page.getByText(/Could not open checkout/))
      .toBeVisible()
    expect(purchases).toEqual([{ sku: 'small' }])
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    const prefix = import.meta.env.VITE_BILLING_CAPTURE_PREFIX
    if (prefix) await import('@/styles/index.css')
    if (prefix)
      for (const width of [390, 1280]) {
        await page.viewport(width, 1650)
        await document.fonts.ready
        await page.screenshot({ path: prefix + width + '.png' })
      }
  })
})
