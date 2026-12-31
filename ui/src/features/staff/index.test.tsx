import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { WRITE_OUTCOME_UNKNOWN } from '@/lib/api'

const staff = {
  email: 'jordan@arcforge.example',
  name: 'jordan',
  accountsUrl: null,
  staff: true,
  staffRole: 'admin',
}
const rows = [
  {
    order_id: '11111111-1111-4111-8111-111111111111',
    account_id: 'c7k2mq',
    sku: 'team',
    agent_name: 'Reef',
    owner_joined: 0,
    paid_at: 1,
    subscription_id: 'sub_1Abcdefghij',
    state: null,
    box_id: null,
  },
]
const provisionAccount = { id: 'c7k2mq', name: 'Example Studio', role: 'owner' }
const provisionOwner = {
  uid: '11111111-1111-4111-8111-111111111111',
  name: 'Pat Owner',
  email: 'pat@example.test',
  role: 'owner',
}

afterEach(() => vi.unstubAllGlobals())

describe('Staff page', () => {
  it('creates an empty account through the account API and shows the actual pending owner invitation', async () => {
    const writes: unknown[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return Response.json([])
      writes.push([url, JSON.parse(String(init.body))])
      return Response.json(
        { id: 'c7k2mq', name: 'Existing pending account', pending: true },
        { status: 201 }
      )
    })
    const s = await renderRoute('/staff/accounts', { me: staff })
    await s.getByRole('button', { name: 'Create an account' }).click()
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Account name' }),
      'Runner Takeover Pilot'
    )
    await s.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect
      .element(s.getByText('Existing pending account', { exact: true }))
      .toBeVisible()
    await expect
      .element(s.getByText(/An Owner invitation is already pending/))
      .toBeVisible()
    expect(writes).toEqual([
      ['/api/accounts', { name: 'Runner Takeover Pilot' }],
    ])
  })

  it('hides empty-account creation on the Staff support view', async () => {
    const s = await renderRoute('/staff/accounts', {
      me: { ...staff, staffRole: 'support' },
    })
    await expect
      .element(s.getByRole('textbox', { name: 'Find an account' }))
      .toBeVisible()
    expect(
      s.getByRole('button', { name: 'Create an account' }).query()
    ).toBeNull()
  })

  it('recognizes the requested account after server name normalization', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url === '/api/accounts'
        ? Response.json(
            { id: 'c7k2mq', name: 'Café', pending: true },
            { status: 201 }
          )
        : Response.json([])
    )
    const s = await renderRoute('/staff/accounts', { me: staff })
    await s.getByRole('button', { name: 'Create an account' }).click()
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Account name' }),
      'Cafe\u0301'
    )
    await s.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect
      .element(s.getByText(/Accept the Owner invitation/))
      .toBeVisible()
  })

  it.each(['connection lost', 'malformed receipt'])(
    'holds a single POST when the result is unknown: %s',
    async (failure) => {
      let writes = 0
      vi.stubGlobal('fetch', async (url: string) => {
        if (url !== '/api/accounts') return Response.json([])
        writes++
        if (failure === 'connection lost')
          throw new TypeError('Failed to fetch')
        return Response.json(
          { id: {}, name: {}, pending: true },
          { status: 201 }
        )
      })
      const s = await renderRoute('/staff/accounts', { me: staff })
      await s.getByRole('button', { name: 'Create an account' }).click()
      const input = s.getByRole('textbox', { name: 'Account name' })
      const submit = s.getByRole('button', {
        name: 'Create account',
        exact: true,
      })
      await userEvent.fill(input, 'Runner Takeover Pilot')
      await submit.click()
      await expect
        .element(s.getByText(/Check for an Owner invitation/))
        .toBeVisible()
      await expect.element(submit).toBeDisabled()
      expect(writes).toBe(1)
    }
  )

  it('opens one of your accounts directly and keeps Staff access collapsed', async () => {
    const account = { id: 'c7k2mq', name: 'Acme', role: 'owner' }
    const paths: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.startsWith('/api/staff/')) paths.push(url)
      if (url.startsWith('/api/staff/accounts?'))
        return Response.json({ accounts: [], complete: true })
      if (url === '/api/staff/accounts/c7k2mq')
        return Response.json({
          account,
          members: [],
          invitations: [],
          boxes: [],
          orders: [],
          activity: [],
        })
      return Response.json({ claws: [] })
    })
    const s = await renderRoute('/staff/accounts', {
      me: { ...staff, accounts: [account] },
    })
    await expect
      .element(s.getByRole('button', { name: /Staff access/ }))
      .toHaveAttribute('aria-expanded', 'false')
    await s
      .getByRole('region', { name: 'Your accounts' })
      .getByRole('button', { name: /Acme/ })
      .click()
    await expect
      .element(s.getByRole('article', { name: 'Account c7k2mq' }))
      .toBeVisible()
    const overview = s.getByRole('tabpanel', { name: 'Overview' })
    for (const name of ['Computers', 'People']) {
      await expect
        .element(
          overview
            .getByRole('region', { name })
            .getByText(
              name === 'Computers'
                ? 'No computers to show.'
                : 'No people to show.'
            )
        )
        .toBeVisible()
    }
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Find an account' }),
      'Example'
    )
    await s.getByRole('button', { name: 'Find', exact: true }).click()
    await expect.element(s.getByText('No account found.')).toBeVisible()
    await s.getByRole('button', { name: 'Clear account search' }).click()
    await expect
      .element(s.getByRole('region', { name: 'Your accounts' }))
      .toBeVisible()
    expect(paths).toEqual([
      '/api/staff/accounts/c7k2mq',
      '/api/staff/accounts?q=Example',
    ])
  })

  it('saves a Stripe-free computer request for review', async () => {
    const input = {
      account: provisionAccount.id,
      recipient: provisionOwner.uid,
      agent_name: 'Reef',
    }
    const writes: unknown[] = []
    let row: unknown
    let finishRequest = () => {}
    const requestInFlight = new Promise<void>((resolve) => {
      finishRequest = resolve
    })
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/staff/accounts?q=Example')
        return Response.json({ accounts: [provisionAccount], complete: true })
      if (url === '/api/staff/accounts/c7k2mq')
        return Response.json({
          members: [
            provisionOwner,
            {
              ...provisionOwner,
              uid: '22222222-2222-4222-8222-222222222222',
              name: 'Alex Owner',
              email: 'alex@example.test',
            },
            {
              ...provisionOwner,
              uid: '33333333-3333-4333-8333-333333333333',
              name: 'Jordan Admin',
              email: 'jordan@example.test',
              role: 'admin',
            },
          ],
        })
      if (init?.method !== 'POST')
        return Response.json({ requests: row ? [row] : [] })
      const payload = JSON.parse(String(init.body))
      writes.push([url, payload])
      await requestInFlight
      row = { status: 'awaiting_review', ...payload }
      return Response.json(row, { status: 201 })
    })
    const s = await renderRoute('/staff', {
      me: staff,
      adoptions: [],
      'staff-support': [],
    })
    const nav = s.getByRole('main').getByRole('navigation', { name: 'Staff' })
    await expect
      .element(nav.getByRole('link', { name: 'Accounts', exact: true }))
      .toHaveAttribute('aria-current', 'page')
    await nav.getByRole('link', { name: 'Tickets', exact: true }).click()
    await expect
      .element(s.getByText('Support desk is not connected.', { exact: true }))
      .toBeVisible()
    await nav.getByRole('link', { name: 'Provisioning', exact: true }).click()
    await expect
      .element(nav.getByRole('link', { name: 'Provisioning', exact: true }))
      .toHaveAttribute('aria-current', 'page')
    const submit = s.getByRole('button', {
      name: 'Submit request',
      exact: true,
    })
    const agent = s.getByRole('textbox', { name: 'New agent name' })
    await expect.element(submit).toBeDisabled()
    await s.getByRole('button', { name: 'Account Select an account' }).click()
    await userEvent.fill(
      s.getByPlaceholder('Search by name, email or ID'),
      'Example'
    )
    await s.getByRole('option', { name: /Example Studio/ }).click()
    await userEvent.fill(agent, 'Reef')
    await expect.element(submit).toBeDisabled()
    await s
      .getByRole('button', { name: 'Account owner Select an owner' })
      .click()
    const ownerSearch = s.getByPlaceholder('Search owners by name or email')
    await expect
      .element(s.getByRole('option', { name: /Jordan Admin/ }))
      .not.toBeInTheDocument()
    await userEvent.fill(ownerSearch, 'pat@')
    await s.getByRole('option', { name: /Pat Owner/ }).click()
    await userEvent.fill(agent, '!invalid')
    await expect.element(submit).toBeDisabled()
    await userEvent.fill(agent, 'Reef')
    await submit.click()
    await s.getByRole('tab', { name: /Link a purchase/ }).click()
    finishRequest()
    const requestTab = s.getByRole('tab', { name: /Request a computer/ })
    await expect.element(requestTab.getByText('Request saved')).toBeVisible()
    await requestTab.click()
    await expect
      .element(
        s.getByText(
          /Request saved for review. Deployment requires separate approval/
        )
      )
      .toBeVisible()
    const requests = s.getByRole('region', { name: 'Recent computer requests' })
    await expect.element(requests.getByText('Reef')).toBeVisible()
    await expect.element(requests.getByText('Awaiting review')).toBeVisible()
    expect(writes).toEqual([
      ['/api/staff/box-build-requests', { ...input, id: expect.any(String) }],
    ])
  })

  it('links a purchase for a new customer and shows the two Stripe values to set', async () => {
    const sent: unknown[] = []
    const paths: string[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/staff/box-build-requests')
        return Response.json({ requests: [] })
      if (url === '/api/staff/high/session')
        return Response.json({ ready: true })
      if (init?.method === 'POST') paths.push(url)
      sent.push(JSON.parse(String(init?.body)))
      return Response.json(
        {
          order_id: '22222222-2222-4222-8222-222222222222',
          account_id: 'c9x8w7',
          stripe: {
            subscription: {
              id: 'sub_2Abcdefghij',
              metadata: { order_id: '22222222-2222-4222-8222-222222222222' },
            },
            price: { id: 'price_hand', metadata: { sku: 'team' } },
          },
        },
        { status: 201 }
      )
    })
    const s = await renderRoute('/staff/provisioning', {
      me: staff,
      adoptions: rows,
    })
    await expect
      .element(s.getByText('Waiting for the customer to join'))
      .toBeVisible()
    const purchase = s.getByRole('tab', { name: /Link a purchase/ })
    await purchase.click()
    await expect
      .element(s.getByRole('button', { name: 'Submit request', exact: true }))
      .not.toBeInTheDocument()
    const stripe = s.getByRole('textbox', { name: 'Stripe subscription ID' })
    await userEvent.fill(stripe, 'sub_2Abcdefghij')
    await s.getByRole('tab', { name: /Request a computer/ }).click()
    await purchase.click()
    await expect.element(stripe).toHaveValue('sub_2Abcdefghij')
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Customer email' }),
      'owner@acme.example'
    )
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Organisation name (the business)' }),
      'Acme'
    )
    await userEvent.click(s.getByRole('button', { name: 'Link and build' }))
    await expect
      .element(s.getByText('order_id = 22222222-2222-4222-8222-222222222222'))
      .toBeVisible()
    await expect.element(s.getByText('sku = team')).toBeVisible()
    // A big action: the step-up path (worker/staff.ts).
    expect(paths).toEqual(['/api/staff/high/adoptions'])
    expect(sent).toEqual([
      {
        subscription_id: 'sub_2Abcdefghij',
        sku: 'team',
        agent_name: 'Reef',
        email: 'owner@acme.example',
        account_name: 'Acme',
      },
    ])
  })

  it('reuses the computer request ID after leaving the page during a write', async () => {
    const ids: string[] = []
    let finishRequest!: (reply: Response) => void
    const lost = new Promise<Response>((resolve) => {
      finishRequest = resolve
    })
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/staff/accounts/c7k2mq')
        return Response.json({ members: [provisionOwner] })
      if (init?.method !== 'POST') return Response.json({ requests: [] })
      const input = JSON.parse(String(init.body))
      ids.push(input.id)
      if (ids.length === 1) return lost
      return Response.json(
        { ...input, status: 'awaiting_review' },
        { status: 201 }
      )
    })
    const s = await renderRoute('/staff/provisioning', {
      me: { ...staff, accounts: [provisionAccount] },
      adoptions: [],
    })
    const nav = s.getByRole('main').getByRole('navigation', { name: 'Staff' })
    const submit = s.getByRole('button', {
      name: 'Submit request',
      exact: true,
    })
    const fill = async () => {
      await s.getByRole('button', { name: 'Account Select an account' }).click()
      await s.getByRole('option', { name: /Example Studio/ }).click()
      await expect
        .element(s.getByRole('button', { name: 'Account owner Pat Owner' }))
        .toBeVisible()
      await userEvent.fill(
        s.getByRole('textbox', { name: 'New agent name' }),
        'Reef'
      )
    }

    await fill()
    await submit.click()
    await expect.poll(() => ids.length).toBe(1)
    await expect.element(submit).toBeDisabled()
    await nav.getByRole('link', { name: 'Tickets', exact: true }).click()
    await nav.getByRole('link', { name: 'Provisioning', exact: true }).click()
    await expect.element(submit).toBeDisabled()
    finishRequest(new Response('', { status: 201 }))
    await expect.element(s.getByRole('alert')).toBeVisible()
    await fill()
    await submit.click()
    await expect.element(s.getByText(/Request saved for review/)).toBeVisible()
    expect(ids).toEqual([expect.any(String), ids[0]])
  })

  it('keeps a purchase locked after leaving the page during a write', async () => {
    let writes = 0
    let loseReply!: (reason: Error) => void
    const lost = new Promise<Response>((_, reject) => {
      loseReply = reject
    })
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/staff/high/session')
        return Response.json({ ready: true })
      if (init?.method !== 'POST') return Response.json({ requests: [] })
      writes++
      return lost
    })
    const s = await renderRoute('/staff/provisioning', {
      me: staff,
      adoptions: [],
    })
    const nav = s.getByRole('main').getByRole('navigation', { name: 'Staff' })
    const purchase = s.getByRole('tab', { name: /Link a purchase/ })
    const submit = s.getByRole('button', { name: 'Link and build' })
    await purchase.click()
    for (const [label, value] of [
      ['Stripe subscription ID', 'sub_fixture'],
      ['Customer email', 'owner@acme.example'],
      ['Organisation name (the business)', 'Acme'],
    ]) {
      await userEvent.fill(
        s.getByRole('textbox', { name: label, exact: true }),
        value
      )
    }

    await submit.click()
    await expect.poll(() => writes).toBe(1)
    await expect.element(submit).toBeDisabled()
    await nav.getByRole('link', { name: 'Tickets', exact: true }).click()
    await nav.getByRole('link', { name: 'Provisioning', exact: true }).click()
    await purchase.click()
    await expect.element(submit).toBeDisabled()
    loseReply(new TypeError('Failed to fetch'))
    await expect
      .element(s.getByRole('alert'))
      .toHaveTextContent(WRITE_OUTCOME_UNKNOWN)
    await expect.element(submit).toBeDisabled()
    expect(writes).toBe(1)
  })

  // Both the session check and the write enforce step-up independently.
  it.each([
    [
      'the protected session check verifies missing step-up',
      async () => Response.json({ error: 'step-up needed' }, { status: 403 }),
    ],
    [
      'the write rejects an expired session after the check',
      async (url: string) =>
        url === '/api/staff/high/session'
          ? Response.json({ ready: true })
          : Response.json({ error: 'step-up needed' }, { status: 403 }),
    ],
  ])(
    'sends a staff admin to the YubiKey step-up when %s',
    async (_, answer) => {
      // Only the step-up path answers that way: the staff session is fine.
      vi.stubGlobal('fetch', async (url: string) =>
        url.startsWith('/api/staff/high/')
          ? answer(url)
          : Response.json({ adoptions: [], requests: [] })
      )
      const s = await renderRoute('/staff/provisioning', {
        me: staff,
        adoptions: [],
      })
      await s.getByRole('tab', { name: /Link a purchase/ }).click()
      await userEvent.fill(
        s.getByRole('textbox', { name: 'Stripe subscription ID' }),
        'sub_2Abcdefghij'
      )
      await userEvent.fill(
        s.getByRole('textbox', { name: 'Customer email' }),
        'owner@acme.example'
      )
      await userEvent.fill(
        s.getByRole('textbox', { name: 'Organisation name (the business)' }),
        'Acme'
      )
      await userEvent.click(s.getByRole('button', { name: 'Link and build' }))
      await expect
        .element(s.getByRole('link', { name: 'Confirm with your YubiKey' }))
        .toHaveAttribute('href', '/api/staff/high/ready?to=%2Fstaff')
      await expect
        .element(s.getByRole('link', { name: 'Confirm with your YubiKey' }))
        .toHaveAttribute('target', '_blank')
      await expect
        .element(
          s.getByRole('textbox', { name: 'Organisation name (the business)' })
        )
        .toHaveValue('Acme')
    }
  )

  it('shows Support the list but not the build form', async () => {
    const s = await renderRoute('/staff/provisioning', {
      me: { ...staff, staffRole: 'support' },
      adoptions: rows,
    })
    await expect
      .element(s.getByText('Waiting for the customer to join'))
      .toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Link and build' }))
      .not.toBeInTheDocument()
    await expect
      .element(s.getByRole('button', { name: 'Submit request', exact: true }))
      .not.toBeInTheDocument()
  })

  it('shows nothing to a person who is not staff', async () => {
    const s = await renderRoute('/staff/accounts', {
      me: { ...staff, staff: false },
      adoptions: [],
    })
    await expect
      .element(s.getByText('This page is for Arc Forge staff.'))
      .toBeVisible()
    await expect
      .element(s.getByRole('link', { name: 'Staff' }))
      .not.toBeInTheDocument()
    await expect
      .element(s.getByRole('navigation', { name: 'Staff' }))
      .not.toBeInTheDocument()
  })

  it('lets Support find an account by email and read its card', async () => {
    const paths: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.startsWith('/api/staff/accounts')) paths.push(url)
      if (url.startsWith('/api/staff/accounts?'))
        return Response.json({
          accounts: [{ id: 'c7k2mq', name: 'Acme' }],
          complete: true,
        })
      return Response.json({
        account: { id: 'c7k2mq', name: 'Acme' },
        members: [
          {
            uid: 'u1',
            email: 'owner@acme.example',
            name: 'Pat',
            role: 'owner',
          },
        ],
        invitations: [{ id: 'i1', email: 'new@acme.example' }],
        boxes: [
          {
            id: 'b4x9tz',
            label: 'Sales',
            hostname: 'b4x9tz.arcforge.space',
            status: 'ready',
            version: null,
          },
          {
            id: 'b4x9ty',
            label: 'Studio',
            hostname: 'b4x9ty.arcforge.space',
            status: null,
            version: null,
          },
        ],
        orders: [],
        activity: [],
      })
    })
    const s = await renderRoute('/staff', {
      me: { ...staff, staffRole: 'support' },
      adoptions: rows,
    })
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Find an account' }),
      'owner@acme.example'
    )
    await userEvent.click(s.getByRole('button', { name: 'Find' }))
    await userEvent.click(s.getByRole('button', { name: /Acme/ }))
    const card = s.getByRole('article', { name: 'Account c7k2mq' })
    const overview = card.getByRole('tabpanel', { name: 'Overview' })
    await expect
      .element(
        overview
          .getByRole('button', { name: /Sales/ })
          .getByText('Ready', { exact: true })
      )
      .toBeVisible()
    const people = overview.getByRole('region', { name: 'People' })
    await expect.element(people.getByText('Pat', { exact: true })).toBeVisible()
    await expect.element(people.getByText('owner@acme.example')).toBeVisible()
    await expect
      .element(people.getByText('owner', { exact: true }))
      .toBeVisible()
    await expect
      .element(people.getByText('new@acme.example'))
      .not.toBeInTheDocument()
    const studio = overview.getByRole('button', { name: /Studio/ })
    await expect.element(studio.getByText('Status unavailable')).toBeVisible()
    await studio.click()
    const box = card.getByRole('region', { name: 'Selected computer' })
    await expect
      .element(box.getByText('Computer ID', { exact: true }))
      .toBeVisible()
    await expect.element(box.getByText('b4x9ty.arcforge.space')).toBeVisible()
    await card.getByRole('button', { name: /Sales/ }).click()
    await expect.element(box.getByText('Sales')).toBeVisible()
    await card.getByRole('button', { name: 'View account people' }).click()
    await expect
      .element(card.getByRole('tab', { name: 'People' }))
      .toHaveFocus()
    await expect.element(card.getByText('owner@acme.example')).toBeVisible()
    await expect.element(card.getByText('new@acme.example')).toBeVisible()
    expect(paths).toEqual([
      '/api/staff/accounts?q=owner%40acme.example',
      '/api/staff/accounts/c7k2mq',
    ])
  })

  it('renames and invites without step-up, but still protects role changes', async () => {
    const sent: string[] = []
    let sessionChecks = 0
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/staff/high/session') {
        sessionChecks++
        return Response.json({ ready: true })
      }
      const method = init?.method ?? 'GET'
      if (method !== 'GET') {
        sent.push(`${method} ${url} ${init?.body}`)
        if (url.includes('/high/'))
          return Response.json({ error: 'step-up needed' }, { status: 403 })
        return Response.json({ ok: true }, { status: 202 })
      }
      if (url.startsWith('/api/staff/accounts?'))
        return Response.json({
          accounts: [{ id: 'c7k2mq', name: 'Acme' }],
          complete: true,
        })
      return Response.json({
        account: { id: 'c7k2mq', name: 'Acme' },
        members: [
          {
            uid: '33333333-3333-4333-8333-333333333333',
            email: 'pat@acme.example',
            name: 'Pat',
            role: 'member',
          },
        ],
        invitations: [],
        boxes: [],
        orders: [],
        activity: [],
      })
    })
    const s = await renderRoute('/staff/accounts', {
      me: staff,
      adoptions: [],
      'staff-support': [],
    })
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Find an account' }),
      'c7k2mq'
    )
    await userEvent.click(s.getByRole('button', { name: 'Find' }))
    await userEvent.click(s.getByRole('button', { name: /Acme/ }))
    await s.getByRole('button', { name: 'Rename', exact: true }).click()
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Organisation name', exact: true }),
      'New business'
    )
    await s.getByRole('button', { name: 'Save', exact: true }).click()
    await expect
      .element(s.getByRole('button', { name: 'Rename', exact: true }))
      .toBeVisible()
    expect(sessionChecks).toBe(0)
    await s.getByRole('tab', { name: 'People' }).click()
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Invite a person' }),
      'new@acme.example'
    )
    await s.getByRole('tab', { name: 'Computers' }).click()
    await s.getByRole('tab', { name: 'People' }).click()
    await expect
      .element(s.getByRole('textbox', { name: 'Invite a person' }))
      .toHaveValue('new@acme.example')
    await userEvent.click(s.getByRole('button', { name: 'Invite' }))
    await userEvent.selectOptions(
      s.getByRole('combobox', { name: 'Role of pat@acme.example' }),
      'admin'
    )
    await expect
      .element(s.getByRole('link', { name: 'Confirm with your YubiKey' }))
      .toBeVisible()
    expect(sessionChecks).toBe(1)
    expect(sent).toEqual([
      'PUT /api/staff/accounts/c7k2mq/name {"name":"New business"}',
      'POST /api/staff/accounts/c7k2mq/invites {"email":"new@acme.example"}',
      'PUT /api/staff/high/accounts/c7k2mq/members/33333333-3333-4333-8333-333333333333/role {"role":"admin"}',
    ])
  })

  it('lets a staff admin make a roster member Support', async () => {
    const sent: string[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/staff/high/session')
        return Response.json({ ready: true })
      sent.push(`${init?.method ?? 'GET'} ${url}`)
      return Response.json({ ok: true })
    })
    const s = await renderRoute('/staff/accounts', {
      me: staff,
      adoptions: [],
      'staff-support': [
        { uid: 'u1', name: 'Sam', email: 'sam@x', admin: true, support: false },
        {
          uid: 'u2',
          name: 'Ali',
          email: 'ali@x',
          admin: false,
          support: false,
        },
      ],
    })
    await s.getByRole('button', { name: /Staff access/ }).click()
    await userEvent.click(s.getByRole('button', { name: 'Grant Support role' }))
    await expect.poll(() => sent).toContain('PUT /api/staff/high/support/u2')
  })
})
