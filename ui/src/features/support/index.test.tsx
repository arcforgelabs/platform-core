import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import type { Ticket } from '@/lib/support-api'

afterEach(() => vi.unstubAllGlobals())

const ticket = (over: Partial<Ticket>): Ticket => ({
  id: 'sa00000000',
  account: 'cqrs00',
  box: 'cqrs00',
  title: 'Agent stopped answering',
  state: 'waiting',
  openedBy: 'u1',
  openedName: 'jordan',
  source: 'console',
  created: '2026-11-24T00:00:00Z',
  updated: '2026-11-24T01:00:00Z',
  ...over,
})

const me = {
  email: 'jordan@acme.example',
  name: 'jordan',
  accountsUrl: null,
  accounts: [{ id: 'cqrs00', name: 'Quarry', role: 'member' }],
}

describe('Support page', () => {
  it('keeps a personal pin out of the shared ticket and restores its menu state', async () => {
    const request = ticket({})
    const key = 'support:pins:pin-user:cqrs00'
    const writes: string[] = []
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET') writes.push(path)
      return Response.json(
        path.endsWith('/' + request.id)
          ? { ticket: request, messages: [] }
          : { tickets: [request] }
      )
    })
    try {
      const s = await renderRoute(
        '/support?account=cqrs00&ticket=' + request.id,
        { me: { ...me, uid: 'pin-user' }, claws: [] }
      )
      const menu = s.getByRole('button', {
        name: 'Actions for ' + request.title,
      })
      await menu.click()
      await s.getByRole('menuitem', { name: 'Pin chat' }).click()
      expect(localStorage.getItem(key)).toBe(request.id)
      await menu.click()
      await s.getByRole('menuitem', { name: 'Unpin chat' }).click()
      expect(localStorage.getItem(key)).toBe('')
      expect(writes).toEqual([])
    } finally {
      localStorage.removeItem(key)
      localStorage.removeItem('support:last:pin-user:cqrs00')
    }
  })

  it('restores a readable conversation and respects explicit new requests', async () => {
    const request = ticket({})
    const key = 'support:last:restore-user:cqrs00'
    vi.stubGlobal('fetch', async (path: string) =>
      Response.json(
        path.endsWith('/' + request.id)
          ? { ticket: request, messages: [] }
          : { tickets: [request] }
      )
    )
    try {
      const s = await renderRoute(
        '/support?account=cqrs00&ticket=' + request.id,
        { me: { ...me, uid: 'restore-user' }, claws: [] }
      )
      await vi.waitFor(() => expect(localStorage.getItem(key)).toBe(request.id))
      await s.router.navigate({
        to: '/support',
        search: { account: 'cqrs00', compose: true },
      })
      await expect
        .element(s.getByRole('heading', { name: 'How can we help?' }))
        .toBeVisible()
      await s.router.navigate({ to: '/support', search: { account: 'cqrs00' } })
      await vi.waitFor(() =>
        expect(s.router.state.location.search.ticket).toBe(request.id)
      )
    } finally {
      localStorage.removeItem(key)
    }
  })

  it('adds an earlier page above the latest ticket messages', async () => {
    const request = ticket({})
    vi.stubGlobal('fetch', async (path: string) => {
      if (!path.includes(`/tickets/${request.id}`))
        return Response.json({ tickets: [] })
      const older = path.endsWith('?before=200.2')
      return Response.json({
        ticket: request,
        messages: [
          {
            id: older ? 1 : 2,
            author: 'Staff',
            kind: 'staff',
            body: older ? 'Earlier response' : 'Latest response',
            at: request.created,
          },
        ],
        ...(!older ? { before: '200.2' } : {}),
      })
    })
    const s = await renderRoute(
      `/support?account=cqrs00&ticket=${request.id}`,
      { me }
    )
    await expect.element(s.getByText('Latest response')).toBeVisible()
    const toggle = s.getByRole('button', { name: 'Details', exact: true })
    await toggle.click()
    await expect
      .element(s.getByRole('complementary', { name: 'Details' }))
      .toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect.element(toggle).toHaveAttribute('aria-expanded', 'false')
    await s.getByRole('button', { name: 'Show earlier messages' }).click()
    await expect.element(s.getByText('Earlier response')).toBeVisible()
    expect(
      s
        .getByRole('listitem')
        .all()
        .map((item) => item.element().textContent)
    ).toEqual([
      expect.stringContaining('Earlier response'),
      expect.stringContaining('Latest response'),
    ])
  })

  it('links a support code to the selected account and opens the claimed ticket', async () => {
    const code = 'f'.repeat(32)
    const request = ticket({
      account: 'cqrs01',
      title: 'Email support request',
      channel: 'email',
    })
    const writes: { path: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        writes.push({ path, body: JSON.parse(String(init.body)) })
        return Response.json({ ticket: { id: request.id } }, { status: 201 })
      }
      if (path.endsWith(`/tickets/${request.id}`))
        return Response.json({ ticket: request, messages: [] })
      return Response.json({ tickets: [] })
    })
    const s = await renderRoute('/support?account=cqrs01&requests=true', {
      me: {
        ...me,
        supportClaims: true,
        accounts: [
          ...me.accounts,
          { id: 'cqrs01', name: 'Second account', role: 'member' },
        ],
      },
    })
    await userEvent.click(s.getByRole('button', { name: 'Link a request' }))
    await expect
      .element(s.getByText(/will be added to Second account/))
      .toBeVisible()
    await userEvent.fill(s.getByLabelText('Support code'), code)
    await userEvent.click(
      s.getByRole('button', { name: 'Link request', exact: true })
    )
    await expect
      .element(s.getByRole('dialog', { name: request.title }))
      .toBeVisible()
    expect(s.router.state.location.search).toEqual({
      account: request.account,
      ticket: request.id,
    })
    expect(writes).toEqual([
      { path: '/api/accounts/cqrs01/tickets/claim', body: { code } },
    ])
  })

  it('marks a conversation read on open and lets the customer mark it unread independently of workflow', async () => {
    const request = ticket({
      id: 'sf00000000',
      state: 'open',
      latest: { id: 23, kind: 'staff', body: 'A response' },
    })
    request.receipt = null
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path.endsWith('/read')) {
        expect(init?.method).toBe('PUT')
        request.receipt = JSON.parse(String(init?.body))
        return Response.json(request.receipt)
      }
      return Response.json(
        path.endsWith(request.id)
          ? {
              ticket: request,
              messages: [
                { ...request.latest, author: 'Support', at: request.updated },
              ],
            }
          : { tickets: [request] }
      )
    })
    const s = await renderRoute('/support?requests=true', { me })
    const row = s.getByRole('link', { name: /Agent stopped answering/ })
    await expect.element(row).toHaveTextContent('Unread')
    await row.click()
    await expect
      .element(s.getByRole('button', { name: 'Mark as unread' }))
      .toBeVisible()
    await s.getByRole('button', { name: 'Back to requests' }).click()
    await expect.element(row).not.toHaveTextContent('Unread')
    await row.click()
    await s.getByRole('button', { name: 'Mark as unread' }).click()
    await expect
      .element(s.getByRole('button', { name: 'Mark as read' }))
      .toBeVisible()
    await s.getByRole('button', { name: 'Back to requests' }).click()
    await expect.element(row).toHaveTextContent('Unread')
    await row.click()
    await expect
      .element(s.getByRole('button', { name: 'End Conversation' }))
      .toBeVisible()
  })
  it('lists open tickets, keeps closed ones behind a tap, and searches', async () => {
    const paths: string[] = []
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/me/claws') return Response.json({ claws: [] })
      paths.push(path)
      return Response.json({
        tickets: [
          ticket({
            source: 'agent',
            latest: { id: 12, kind: 'staff', body: 'Please try again' },
          }),
          ticket({
            id: 'sd00000000',
            title: 'Update account details',
            state: 'open',
          }),
          ticket({
            id: 'sc00000000',
            title: 'Cannot finish setup',
            channel: 'email',
            state: 'open',
          }),
          ticket({
            id: 'sb00000000',
            title: 'Invoice question',
            state: 'closed',
            channel: 'sms',
          }),
        ],
      })
    })
    const s = await renderRoute('/support?requests=true', { me })
    await expect.element(s.getByText('Agent stopped answering')).toBeVisible()
    await expect.element(s.getByText('Please try again')).toBeVisible()
    await expect.element(s.getByText('Reply needed')).not.toBeInTheDocument()
    await expect
      .element(s.getByText('Invoice question'))
      .not.toBeInTheDocument()
    const toggle = s.getByRole('button', { name: 'Filter requests' })
    await expect.element(s.getByRole('searchbox')).not.toBeInTheDocument()
    await userEvent.click(toggle)
    await userEvent.click(s.getByRole('button', { name: 'Closed' }))
    await expect.element(s.getByText('Invoice question')).toBeVisible()

    await s.getByRole('searchbox').fill('sms')
    await userEvent.click(toggle)
    await expect.element(s.getByRole('searchbox')).not.toBeInTheDocument()
    await userEvent.click(toggle)
    await expect.element(s.getByRole('searchbox')).toHaveValue('sms')
    await expect
      .element(s.getByText('Agent stopped answering'))
      .not.toBeInTheDocument()
    expect(paths).toEqual(['/api/accounts/cqrs00/tickets'])
  })

  it('opens a ticket, shows the replies and sends a reply', async () => {
    const writes: { method: string; path: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method) {
        writes.push({
          method: init.method,
          path,
          body: JSON.parse(String(init.body)),
        })
        return Response.json({ ok: true }, { status: 201 })
      }
      if (path.endsWith('/tickets/sa00000000'))
        return Response.json({
          ticket: ticket({}),
          messages: [
            {
              id: 1,
              author: 'jordan',
              kind: 'customer',
              body: 'It does not reply.',
              at: '2026-11-24T00:00:00Z',
            },
            {
              id: 2,
              author: 'sam',
              kind: 'staff',
              body: 'Try now please.',
              at: '2026-11-24T01:00:00Z',
            },
            {
              id: 3,
              author: 'Ops',
              kind: 'agent',
              originBox: 'bqrsb2',
              body: 'The channel is responding again.',
              at: '2026-11-24T01:00:00Z',
            },
          ],
        })
      return Response.json({ tickets: [ticket({})] })
    })
    const s = await renderRoute('/support?requests=true', { me })
    await userEvent.click(s.getByText('Agent stopped answering'))
    expect(s.router.state.location.search).toEqual({
      account: 'cqrs00',
      ticket: 'sa00000000',
    })
    await expect.element(s.getByText('Try now please.')).toBeVisible()
    await expect.element(s.getByText(/Arc Forge support · sam/)).toBeVisible()
    await expect.element(s.getByText('Sent by OpenClaw')).toBeVisible()
    await expect.element(s.getByText(/Ops · Box bqrsb2/)).toBeVisible()
    const details = s.getByRole('button', { name: 'Details', exact: true })
    await details.click()
    const people = s.getByRole('complementary', { name: 'Details' })
    await expect
      .element(people.getByRole('img', { name: 'Arc Forge team member' }))
      .toBeVisible()
    await expect
      .element(people.getByRole('img', { name: 'AI agent' }))
      .toBeVisible()
    expect(people.getByRole('img').all()).toHaveLength(2)
    await details.click()
    await userEvent.fill(s.getByLabelText('Reply'), 'Works now, thanks')
    await userEvent.click(s.getByRole('button', { name: 'Send', exact: true }))
    await expect
      .poll(() => writes)
      .toEqual([
        {
          method: 'POST',
          path: '/api/accounts/cqrs00/tickets/sa00000000/messages',
          body: { body: 'Works now, thanks' },
        },
      ])
    await s.getByRole('button', { name: 'End Conversation' }).click()
    await expect
      .poll(() => writes[1])
      .toEqual({
        method: 'PUT',
        path: '/api/accounts/cqrs00/tickets/sa00000000',
        body: { state: 'closed', expectedUpdated: ticket({}).updated },
      })
  })

  it('shows who closed a request and swaps the reply box for Reopen', async () => {
    let request = ticket({
      state: 'closed',
      closedBy: {
        name: 'Sam',
        kind: 'staff',
        at: '2026-11-24T01:00:00Z',
      },
    })
    const writes: unknown[] = []
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const input = JSON.parse(String(init.body))
        writes.push(input)
        request = ticket({ state: input.state })
        return Response.json({ ok: true })
      }
      return Response.json(
        path.endsWith('/' + request.id)
          ? { ticket: request, messages: [] }
          : { tickets: [request] }
      )
    })
    const s = await renderRoute(
      '/support?account=cqrs00&ticket=' + request.id,
      { me }
    )
    await expect
      .element(
        s.getByRole('separator', { name: 'Closed by Sam from Arc Forge' })
      )
      .toBeVisible()
    await expect.element(s.getByText(/This request is closed/)).toBeVisible()
    await expect.element(s.getByLabelText('Reply')).not.toBeInTheDocument()
    await expect
      .element(s.getByRole('button', { name: 'End Conversation' }))
      .not.toBeInTheDocument()
    await s.getByRole('button', { name: 'Reopen', exact: true }).click()
    await expect
      .poll(() => writes)
      .toEqual([{ state: 'open', expectedUpdated: ticket({}).updated }])
    await expect.element(s.getByLabelText('Reply')).toHaveFocus()
    await expect
      .element(s.getByRole('separator', { name: /Closed by/ }))
      .not.toBeInTheDocument()
    await s.getByRole('button', { name: 'End Conversation' }).click()
    await expect
      .element(s.getByRole('button', { name: 'Reopen', exact: true }))
      .toHaveFocus()
  })

  it.each(['reopened elsewhere', 'failed'])(
    'does not reopen a request closed while typing after an own close that %s',
    async (earlier) => {
      let request = ticket({ state: 'open' })
      const writes: unknown[] = []
      vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          const input = JSON.parse(String(init.body))
          writes.push(input.state)
          if (earlier === 'failed')
            return Response.json({ error: 'try again' }, { status: 500 })
          request = ticket({ state: input.state })
          return Response.json({ ok: true })
        }
        return Response.json(
          path.endsWith('/' + request.id)
            ? { ticket: request, messages: [] }
            : { tickets: [request] }
        )
      })
      const s = await renderRoute(
        '/support?account=cqrs00&ticket=' + request.id,
        { me }
      )
      const refresh = (state: Ticket['state']) => {
        request = ticket({ state })
        return s.router.options.context.queryClient.invalidateQueries({
          queryKey: ['ticket', request.id],
        })
      }
      const reopen = s.getByRole('button', { name: 'Reopen', exact: true })
      await s.getByRole('button', { name: 'End Conversation' }).click()
      if (earlier === 'failed')
        await expect.element(s.getByText('try again')).toBeVisible()
      else {
        await expect.element(reopen).toHaveFocus()
        await refresh('open')
      }
      await s.getByLabelText('Reply').click()
      await userEvent.keyboard('Still')
      await refresh('closed')
      await expect.element(reopen).toBeVisible()
      await expect.element(reopen).not.toHaveFocus()
      await userEvent.keyboard(' broken')
      expect(writes).toEqual(['closed'])
    }
  )

  it('opens a closed request directly even when it is outside the current list', async () => {
    const account = 'cqrs01'
    const request = ticket({ account, state: 'closed' })
    const paths: string[] = []
    vi.stubGlobal('fetch', async (path: string) => {
      paths.push(path)
      if (path.endsWith(`/tickets/${request.id}`))
        return Response.json({ ticket: request, messages: [] })
      return Response.json({ tickets: [] })
    })
    const s = await renderRoute(
      `/support?account=${account}&ticket=${request.id}`,
      { me }
    )
    await expect
      .element(s.getByRole('dialog', { name: request.title }))
      .toBeVisible()
    expect(paths).toContain(`/api/accounts/${account}/tickets/${request.id}`)
    await userEvent.click(
      s.getByRole('button', { name: 'Back to requests', exact: true })
    )
    await expect.element(s.getByRole('dialog')).not.toBeInTheDocument()
    expect(s.router.state.location.search).toEqual({ account, requests: true })
  })

  it('shows an unavailable request without exposing another account’s ticket', async () => {
    vi.stubGlobal('fetch', async (path: string) =>
      path.endsWith('/tickets/sa00000000')
        ? Response.json({ error: 'not found' }, { status: 404 })
        : Response.json({ tickets: [] })
    )
    const s = await renderRoute('/support?account=cqrs00&ticket=sa00000000', {
      me,
    })
    await expect
      .element(s.getByText('This support request is unavailable.'))
      .toBeVisible()
    await expect.element(s.getByLabelText('Reply')).not.toBeInTheDocument()
  })

  it('hides cached request details when access is revoked', async () => {
    const request = ticket({})
    let allowed = true
    vi.stubGlobal('fetch', async (path: string) => {
      if (path.endsWith(`/tickets/${request.id}`))
        return allowed
          ? Response.json({ ticket: request, messages: [] })
          : Response.json({ error: 'not found' }, { status: 404 })
      return Response.json({ tickets: [] })
    })
    const s = await renderRoute(
      `/support?account=${request.account}&ticket=${request.id}`,
      { me }
    )
    await expect
      .element(s.getByRole('dialog', { name: request.title }))
      .toBeVisible()
    allowed = false
    await s.router.options.context.queryClient.invalidateQueries({
      queryKey: ['ticket', request.id],
    })
    await expect
      .element(s.getByRole('dialog', { name: 'Support request' }))
      .toBeVisible()
    await expect.element(s.getByText(request.title)).not.toBeInTheDocument()
  })

  it('keeps the description and the same key after a missing receipt', async () => {
    const ids: string[] = []
    vi.stubGlobal('fetch', async (_path: string, init?: RequestInit) => {
      if (!init?.method)
        return Response.json({ tickets: [], creationKeys: true })
      ids.push(JSON.parse(String(init.body)).requestId)
      return Response.json(ids.length === 1 ? {} : { ticket: ticket({}) })
    })
    const s = await renderRoute('/support', { me, claws: [] })
    await expect
      .element(s.getByRole('heading', { name: 'How can we help?' }))
      .toBeVisible()
    const details = s.getByLabelText('What went wrong?')
    await userEvent.fill(details, 'A question')
    const send = s.getByRole('button', { name: 'Send request' })
    await userEvent.click(send)
    await expect
      .element(s.getByText('Could not confirm your request.'))
      .toBeVisible()
    await expect.element(details).toHaveValue('A question')
    await userEvent.click(send)
    await expect.poll(() => ids.length).toBe(2)
    expect(ids[0]).toBeTruthy()
    expect(ids[1]).toBe(ids[0])
  })
  it('sends a new request for the account', async () => {
    const writes: { path: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method) {
        writes.push({ path, body: JSON.parse(String(init.body)) })
        return Response.json({ ticket: ticket({}) }, { status: 201 })
      }
      return Response.json({ tickets: [] })
    })
    const s = await renderRoute('/support', {
      me,
      claws: [
        {
          account: 'cqrs00',
          name: 'cqrs00',
          label: 'Quarry agent',
          url: 'https://q',
        },
      ],
    })
    await expect
      .element(s.getByRole('heading', { name: 'How can we help?' }))
      .toBeVisible()
    const send = s.getByRole('button', { name: 'Send request' })
    await expect.element(send).toBeDisabled()
    await expect
      .element(s.getByLabelText('Short title'))
      .not.toBeInTheDocument()
    await userEvent.fill(
      s.getByLabelText('What went wrong?'),
      'It takes a minute.'
    )
    await expect.element(s.getByRole('dialog')).not.toBeInTheDocument()
    expect(s.getByRole('combobox').elements()).toHaveLength(0)
    await expect
      .element(s.getByRole('button', { name: 'Attach image' }))
      .toBeVisible()
    await userEvent.click(send)
    await expect
      .poll(() => writes)
      .toEqual([
        {
          path: '/api/accounts/cqrs00/tickets',
          body: {
            body: 'It takes a minute.',
            box: null,
          },
        },
      ])
  })
})
