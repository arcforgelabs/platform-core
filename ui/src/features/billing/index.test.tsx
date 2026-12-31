import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { demoBilling } from '@/lib/demo-data'

describe('Billing page', () => {
  it('hides cached invoices and portal actions for a single-account member', async () => {
    const s = await renderRoute('/billing', {
      billing: demoBilling,
      me: {
        email: 'member@example.test',
        accounts: [{ id: 'c7k2mq', name: 'Studio', role: 'member' }],
      },
    })
    await expect
      .element(
        s.getByText('Organisation billing is unavailable for this account.')
      )
      .toBeVisible()
    expect(s.getByText('Business', { exact: true }).elements()).toHaveLength(0)
    expect(
      s.getByRole('button', { name: 'Open billing portal' }).elements()
    ).toHaveLength(0)
  })
  it('shows the plan, the details with Update and the invoice history', async () => {
    const s = await renderRoute('/billing', { billing: demoBilling })
    await expect.element(s.getByText('Business', { exact: true })).toBeVisible()
    await expect.element(s.getByText('Visa ••••4242')).toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Open billing portal' }))
      .toBeVisible()
    await expect.element(s.getByText('1 Oct 2026')).toBeVisible()
  })
})

describe('Billing page before billing is connected', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the whole layout, with dashes and an empty invoice area', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'not found' }, { status: 404 }))
    )
    const s = await renderRoute('/billing', {})
    await expect
      .element(s.getByText('Invoice history', { exact: true }))
      .toBeVisible()
    await expect.element(s.getByText('No invoice history yet')).toBeVisible()
    await expect.element(s.getByText('Payment method')).toBeVisible()
    await expect.element(s.getByText('Plan', { exact: true })).toBeVisible()
    expect(s.getByText('is not connected yet').elements()).toHaveLength(0)
  })
})

describe('Owner billing outside the statement pilot', () => {
  afterEach(() => vi.unstubAllGlobals())
  const owner = {
    email: 'owner@example.test',
    uid: 'viewer',
    accounts: [{ id: 'c7k2mq', name: 'Studio', role: 'owner' }],
  }
  const orders = [
    {
      name: 'Helper',
      plan: 'Team',
      details: {
        renewal: 'off',
        periodEnd: Date.UTC(2027, 0, 2),
        latest: {
          reference: 'INV1',
          issued: Date.UTC(2026, 11, 2),
          status: 'paid',
          totalAudMinor: 600,
        },
      },
    },
  ]
  function reader(response: unknown, result = 200) {
    const paths: string[] = []
    vi.stubGlobal('fetch', async (path: string) => {
      paths.push(path)
      if (path.endsWith('/billing/computers'))
        return Response.json(response, { status: result })
      return Response.json({ error: 'not found' }, { status: 404 })
    })
    return paths
  }

  it('shows recent paid orders for the selected organisation and never uses unscoped cached billing', async () => {
    const paths = reader({ accountId: 'c9zzzz', orders, more: true })
    const s = await renderRoute('/billing?account=c9zzzz', {
      me: {
        ...owner,
        accounts: [
          ...owner.accounts,
          { id: 'c9zzzz', name: 'Other', role: 'owner' },
        ],
      },
      billing: demoBilling,
    })
    await expect.element(s.getByText('Helper · Team')).toBeVisible()
    await expect
      .element(s.getByText(/Latest invoice INV1.*6.00.*Paid/))
      .toBeVisible()
    await expect
      .element(s.getByText(/Current period ends 2 Jan 2027/))
      .toBeVisible()
    await expect.element(s.getByText(/Automatic renewal.*Off/)).toBeVisible()
    await expect
      .element(s.getByText(/five most recent paid orders/))
      .toBeVisible()
    expect(paths.filter((p) => p.includes('/billing/'))).toEqual([
      '/api/accounts/c9zzzz/billing/statement',
      '/api/accounts/c9zzzz/billing/computers',
    ])
    expect(paths).not.toContain('/api/billing')
    expect(document.body.textContent).not.toContain('Business')
  })

  it('does not present unavailable invoices as empty or renewals as confirmed', async () => {
    reader({
      accountId: 'c7k2mq',
      orders: [{ name: 'Archive', plan: 'Personal', details: null }],
      portalAvailable: true,
    })
    const s = await renderRoute('/billing', { me: owner })
    await expect
      .element(s.getByText('Latest invoice unavailable.'))
      .toBeVisible()
    await expect
      .element(s.getByText(/Automatic renewal.*Unavailable/))
      .toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Open billing portal' }))
      .toBeVisible()
    expect(document.body.textContent).not.toContain('No invoice history yet')
  })

  it('explains missing paid orders without offering a payment portal', async () => {
    reader({ accountId: 'c7k2mq', orders: [], portalAvailable: false })
    const s = await renderRoute('/billing', { me: owner })
    await expect.element(s.getByText(/No paid computer orders/)).toBeVisible()
    expect(document.body.textContent).not.toContain('Open billing portal')
  })

  it('hides a mismatched response and offers retry', async () => {
    reader({ accountId: 'c9zzzz', orders, portalAvailable: true })
    const s = await renderRoute('/billing', { me: owner })
    await expect
      .element(s.getByRole('button', { name: 'Retry billing' }))
      .toBeVisible()
    expect(document.body.textContent).not.toContain('INV1')
  })

  it('does not fall through when the mapped statement is under review', async () => {
    const paths: string[] = []
    vi.stubGlobal('fetch', async (path: string) => {
      paths.push(path)
      return Response.json({ state: 'review' })
    })
    const s = await renderRoute('/billing', { me: owner })
    await expect
      .element(s.getByText('Your statement is under review.'))
      .toBeVisible()
    expect(paths.some((p) => p.endsWith('/billing/computers'))).toBe(false)
  })
})
