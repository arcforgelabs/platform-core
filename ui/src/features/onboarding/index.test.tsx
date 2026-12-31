import '@/styles/index.css'
import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { page } from 'vitest/browser'
import { demoUsage } from '@/lib/demo-data'

const base = {
  email: 'jordan@acme.example',
  name: 'jordan',
  accountsUrl: null,
}
const products = { products: [{ sku: 'personal', label: 'Personal' }] }

afterEach(() => {
  sessionStorage.removeItem('purchase-intent')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('First sign-in', () => {
  it('retries a failed first account load before opening setup', async () => {
    const { innerWidth, innerHeight } = window
    onTestFinished(() => page.viewport(innerWidth, innerHeight))
    await page.viewport(320, 568)
    let finish!: (response: Response) => void
    const retry = new Promise<Response>((resolve) => {
      finish = resolve
    })
    vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }))
    const s = await renderRoute('/', {
      me: undefined,
      claws: [],
      usage: demoUsage,
    })
    const heading = s.getByRole('heading', {
      name: 'We couldn’t load your account',
    })
    await expect.element(heading).toBeVisible()
    const button = s.getByRole('button', { name: 'Try again' })
    const bounds = heading.element().getBoundingClientRect()
    expect(bounds.left).toBeGreaterThan(0)
    expect(bounds.top).toBeGreaterThan(0)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
      window.innerWidth
    )
    vi.stubGlobal('fetch', async (url: string) =>
      url === '/api/me' ? retry : Response.json(products)
    )
    await button.click()
    await expect
      .element(s.getByRole('button', { name: 'Trying again…' }))
      .toBeDisabled()
    finish(Response.json({ ...base, accounts: [] }))
    await expect.element(s.getByLabelText('Organisation name')).toBeVisible()
  })

  it('creates only an organisation and waits for live membership before agent setup', async () => {
    const { innerWidth, innerHeight } = window
    onTestFinished(() => page.viewport(innerWidth, innerHeight))
    await page.viewport(1280, 920)
    const writes: unknown[] = []
    const other = { id: 'c22222', name: 'Unrelated', role: 'owner' }
    let accepted = false
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/me')
        return Response.json({
          ...base,
          accounts: accepted
            ? [other, { id: 'c7k2mq', name: 'Acme', role: 'owner' }]
            : [other],
        })
      if (init?.method !== 'POST') return Response.json(products)
      writes.push([url, JSON.parse(String(init.body))])
      return Response.json(
        { id: 'c7k2mq', name: 'Acme', pending: true },
        { status: 201 }
      )
    })
    const s = await renderRoute('/', {
      usage: demoUsage,
      claws: [],
      me: { ...base, accounts: [] },
    })
    const create = s.getByRole('button', { name: 'Create organisation' })
    await expect.element(create).toBeDisabled()
    const sidebar = () => document.querySelector('[data-slot="sidebar"]')
    expect(sidebar()).toBeNull()
    await expect.element(s.getByText(/Choose a plan/)).not.toBeInTheDocument()
    await s.getByLabelText('Organisation name').fill(' Acme ')
    await create.click()
    await expect
      .element(s.getByRole('heading', { name: 'Check your email' }))
      .toBeVisible()
    await expect.element(s.getByText('Acme', { exact: true })).toBeVisible()
    const check = s.getByRole('button', { name: 'Check again' })
    await check.click()
    await expect.element(s.getByText(/Still waiting/)).toBeVisible()
    expect(sidebar()).toBeNull()
    accepted = true
    window.dispatchEvent(new Event('focus'))
    await expect
      .element(s.getByRole('heading', { name: 'Create an agent' }))
      .toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Local', exact: true }))
      .toBeVisible()
    expect(sidebar()).not.toBeNull()
    expect(s.router.state.location.search).toMatchObject({ account: 'c7k2mq' })
    expect(writes).toEqual([['/api/accounts', { name: 'Acme' }]])
  })

  it('keeps the email step after reload when the invited role is not Owner', async () => {
    const s = await renderRoute(
      '/create-agent?account=c7k2mq&invitation=c7k2mq',
      {
        claws: [],
        me: {
          ...base,
          accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'member' }],
        },
      }
    )
    await expect
      .element(s.getByRole('heading', { name: 'Check your email' }))
      .toBeVisible()
    expect(
      s.getByRole('button', { name: 'Create organisation' }).elements()
    ).toHaveLength(0)
  })

  it('stops setup if the membership check fails on return', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }))
    const s = await renderRoute(
      '/create-agent?account=c7k2mq&invitation=c7k2mq',
      {
        claws: [],
        me: { ...base, accounts: [] },
      }
    )
    await expect
      .element(s.getByRole('button', { name: 'Check again' }))
      .toBeVisible()
    window.dispatchEvent(new Event('focus'))
    await expect
      .element(s.getByRole('alert'))
      .toHaveTextContent('We couldn’t load your account')
    await expect
      .element(s.getByLabelText('Organisation name'))
      .not.toBeInTheDocument()
    vi.stubGlobal('fetch', async () => Response.json({ ...base, accounts: [] }))
    await s.getByRole('button', { name: 'Try again' }).click()
    await expect
      .element(s.getByRole('heading', { name: 'Check your email' }))
      .toBeVisible()
    expect(s.router.state.location.search).toMatchObject({
      invitation: 'c7k2mq',
    })
  })

  it('holds an unclear invitation result without offering another write', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ pending: false }))
    const s = await renderRoute('/create-agent', {
      claws: [],
      me: { ...base, accounts: [] },
    })
    await s.getByLabelText('Organisation name').fill('Acme')
    await s.getByRole('button', { name: 'Create organisation' }).click()
    await expect
      .element(s.getByRole('alert'))
      .toHaveTextContent(/Check for an invitation/)
    expect(
      s.getByRole('button', { name: 'Check again' }).elements()
    ).toHaveLength(0)
    expect(
      s.getByRole('button', { name: 'Create organisation' }).elements()
    ).toHaveLength(0)
  })

  it('resumes a previous first purchase with its original request', async () => {
    const { innerWidth, innerHeight } = window
    onTestFinished(() => page.viewport(innerWidth, innerHeight))
    await page.viewport(1280, 920)
    const request = '0b0e7d3c-1111-4222-8333-444455556667'
    sessionStorage.setItem(
      'purchase-intent',
      JSON.stringify({
        selection: JSON.stringify([null, 'personal', 'Acme']),
        request,
      })
    )
    const sent: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('/session'))
          return Response.json({ state: 'complete' })
        if (init?.method !== 'POST') return Response.json(products)
        sent.push({ url, body: JSON.parse(String(init?.body)) })
        return Response.json(
          { order_id: '0b0e7d3c-1111-4222-8333-444455556666' },
          { status: 201 }
        )
      })
    )
    const s = await renderRoute('/', {
      usage: demoUsage,
      claws: [],
      me: { ...base, accounts: [] },
    })
    await expect
      .element(s.getByRole('heading', { name: 'Create an agent' }))
      .toBeVisible()
    await expect
      .element(s.getByRole('heading', { name: 'Name your account' }))
      .not.toBeInTheDocument()
    expect(s.router.state.location.pathname).toBe('/create-agent')
    expect(document.querySelector('[data-slot="sidebar"]')).not.toBeNull()
    await s.getByRole('button', { name: 'Continue to payment' }).click()
    await vi.waitFor(() =>
      expect(s.router.state.location.pathname).toBe(
        '/purchase/0b0e7d3c-1111-4222-8333-444455556666'
      )
    )
    expect(sent).toEqual([
      {
        url: '/api/orders',
        body: {
          sku: 'personal',
          account_name: 'Acme',
          request_id: request,
        },
      },
    ])
  })

  it('after payment, asks the person to open the email link', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ status: 'paid', account_id: 'c7k2mq' }))
    )
    const s = await renderRoute('/?order=o-1', {
      usage: demoUsage,
      claws: [],
      me: { ...base, accounts: [] },
    })
    await expect
      .element(s.getByRole('status'))
      .toHaveTextContent(
        'Payment received. Open the link we sent to your email to finish your account.'
      )
  })

  it('waits while the payment is not in yet', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ status: 'pending', account_id: null }))
    )
    const s = await renderRoute('/?order=o-1', {
      usage: demoUsage,
      claws: [],
      me: { ...base, accounts: [] },
    })
    await expect
      .element(s.getByRole('status'))
      .toHaveTextContent('Waiting for the payment to finish.')
  })

  it("shows the Worker's reason when it refuses", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method !== 'POST'
          ? Response.json(products)
          : Response.json(
              { error: 'You own 5 accounts, the most allowed' },
              { status: 409 }
            )
      )
    )
    const s = await renderRoute('/', {
      usage: demoUsage,
      claws: [],
      me: { ...base, accounts: [] },
    })
    await s.getByLabelText('Organisation name').fill('Acme')
    await s.getByRole('button', { name: 'Create organisation' }).click()
    await expect
      .element(s.getByRole('alert'))
      .toHaveTextContent('You own 5 accounts, the most allowed')
  })

  it('does not show for a person who has an account', async () => {
    const s = await renderRoute('/agents', {
      me: {
        ...base,
        accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'member' }],
      },
      claws: [],
    })
    await expect
      .element(s.getByRole('heading', { name: /^Agents/ }))
      .toBeVisible()
    await expect
      .element(s.getByRole('heading', { name: 'Create an agent' }))
      .not.toBeInTheDocument()
  })

  it('does not show while the Worker does not list accounts yet', async () => {
    const s = await renderRoute('/agents', { me: base, claws: [] })
    await expect
      .element(s.getByRole('heading', { name: /^Agents/ }))
      .toBeVisible()
  })
})

it('keeps an old authenticated order return reachable after accounts appear without claiming an unpaid existing order was paid', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        status: 'pending',
        account_id: 'c7k2mq',
        purchase_account: 'c7k2mq',
      })
    )
  )
  const s = await renderRoute('/?order=0b0e7d3c-1111-4222-8333-444455556666', {
    usage: demoUsage,
    claws: [],
    me: {
      ...base,
      accounts: [{ id: 'c7k2mq', name: 'Example', role: 'owner' }],
    },
  })
  await expect
    .element(s.getByRole('status'))
    .toHaveTextContent('Waiting for the payment to finish.')
  await expect
    .element(s.getByRole('link', { name: 'Continue this order' }))
    .toHaveAttribute(
      'href',
      '/purchase/0b0e7d3c-1111-4222-8333-444455556666?account=c7k2mq'
    )
})
