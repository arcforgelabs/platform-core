import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { StaffTickets } from './tickets'

afterEach(() => vi.unstubAllGlobals())

const ticket = {
  id: 'sa000000000',
  account: 'c7k2mq',
  box: 'b4x9tz',
  title: 'Agent stopped answering',
  state: 'open',
  openedBy: 'u1',
  openedName: 'pat',
  source: 'agent',
  created: '2026-11-24T00:00:00Z',
  updated: '2026-11-24T01:00:00Z',
}

describe('Staff support tickets', () => {
  it('requires staff to check Chatwoot before requesting a resend', async () => {
    const path = '/api/staff/tickets/chatwoot-recovery'
    const post = vi.fn()
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url !== path) return Response.json({})
      if (init?.method === 'POST') {
        post(JSON.parse(String(init.body)))
        return Response.json({ result: 'queued' })
      }
      return Response.json({
        accountId: 42,
        sends: post.mock.calls.length
          ? []
          : [
              {
                id: '170',
                ticketId: ticket.id,
                account: ticket.account,
                kind: 'message',
                canRetry: true,
                attemptedAt: 1700000,
                title: 'Help with setup',
                conversationId: 113,
                contactId: 20,
                excerpt: 'My setup is stuck.',
              },
            ],
      })
    })
    const s = await renderRoute('/staff/tickets', {
      me: {
        email: 'staff@example.com',
        name: 'Staff',
        accountsUrl: null,
        staff: true,
        staffRole: 'support',
        supportDesk: 'https://support.example',
        supportClaims: true,
      },
    })
    const retry = s.getByRole('button', { name: 'Retry send' })
    await expect.element(retry).toBeDisabled()
    await expect
      .element(s.getByRole('link', { name: 'Check in Chatwoot' }))
      .toHaveAttribute(
        'href',
        'https://support.example/app/accounts/42/conversations/113'
      )
    await s
      .getByRole('checkbox', {
        name: 'I checked and found no copy of this message.',
      })
      .click()
    await retry.click()
    await expect.element(s.getByText('Queued to send again.')).toBeVisible()
    expect(post).toHaveBeenCalledWith({
      id: '170',
      kind: 'message',
      attemptedAt: 1700000,
      checked: true,
    })
  })

  it('flags a held destination with no resend action', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json(
        url === '/api/staff/tickets/chatwoot-recovery'
          ? {
              accountId: 42,
              sends: [
                {
                  id: ticket.id,
                  ticketId: ticket.id,
                  account: ticket.account,
                  kind: 'destination',
                  canRetry: false,
                  attemptedAt: 1700000,
                  title: 'Setup request',
                  conversationId: 113,
                  contactId: 20,
                  excerpt: null,
                },
              ],
            }
          : {}
      )
    )
    const s = await renderRoute('/staff/tickets', {
      me: {
        email: 'staff@example.com',
        name: 'Staff',
        accountsUrl: null,
        staff: true,
        staffRole: 'support',
        supportDesk: 'https://support.example',
        supportClaims: true,
      },
    })
    await expect
      .element(
        s.getByText(/Sync paused because Chatwoot contact verification changed/)
      )
      .toBeVisible()
    await expect
      .element(s.getByRole('link', { name: 'Check in Chatwoot' }))
      .toHaveAttribute(
        'href',
        'https://support.example/app/accounts/42/conversations/113'
      )
    await expect
      .element(s.getByRole('button', { name: 'Retry send' }))
      .not.toBeInTheDocument()
  })

  it('opens a queued request for a Platform reply before it reaches Chatwoot', async () => {
    const path = `/api/staff/tickets/${ticket.id}`
    const reply = vi.fn()
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/staff/tickets/chatwoot-recovery')
        return Response.json({
          accountId: 42,
          sends: [
            {
              id: ticket.id,
              ticketId: ticket.id,
              account: ticket.account,
              title: ticket.title,
              kind: 'queued',
              canRetry: false,
              attemptedAt: null,
              conversationId: null,
              contactId: null,
              excerpt: null,
            },
          ],
        })
      if (url === path)
        return Response.json({
          ticket,
          messages: [
            {
              id: 1,
              author: 'Reef',
              kind: 'agent',
              body: 'OpenClaw could not finish setup.',
              at: ticket.created,
            },
          ],
        })
      if (url === path + '/messages' && init?.method === 'POST') {
        reply(JSON.parse(String(init.body)))
        return Response.json({ ok: true }, { status: 201 })
      }
      return Response.json({})
    })
    const s = await renderRoute('/staff/tickets', {
      me: {
        email: 'staff@example.com',
        name: 'Staff',
        accountsUrl: null,
        staff: true,
        staffRole: 'support',
        supportDesk: 'https://support.example',
        supportClaims: true,
      },
    })
    const open = s.getByRole('button', { name: 'Open in Platform' })
    await expect.element(open).toBeVisible()
    await expect
      .element(s.getByRole('link', { name: 'Check in Chatwoot' }))
      .not.toBeInTheDocument()
    await expect
      .element(s.getByRole('button', { name: 'Retry send' }))
      .not.toBeInTheDocument()
    await open.click()
    const dialog = s.getByRole('dialog', { name: ticket.title })
    await expect
      .element(dialog.getByText('OpenClaw could not finish setup.'))
      .toBeVisible()
    await dialog.getByLabelText('Reply').fill('We will check the setup.')
    await dialog.getByRole('button', { name: 'Send to customer' }).click()
    await expect
      .poll(() => reply.mock.calls)
      .toEqual([[{ body: 'We will check the setup.' }]])
  })

  it('creates a support code when staff paste a link from the connected Chatwoot account', async () => {
    const desk = 'https://support.example'
    const fetcher = vi.fn(async () => Response.json({ code: 'b'.repeat(32) }))
    vi.stubGlobal('fetch', fetcher)
    const s = await renderRoute('/staff/tickets', {
      me: {
        email: 'sam@arcforge.example',
        name: 'sam',
        accountsUrl: null,
        staff: true,
        staffRole: 'support',
        supportDesk: desk,
        supportClaims: true,
      },
    })
    const input = s.getByLabelText('Chatwoot conversation link')
    const generate = s.getByRole('button', { name: 'Generate support code' })
    await input.fill(
      'https://another.example/app/accounts/42/conversations/113'
    )
    await expect.element(generate).toBeDisabled()
    await input.fill(`${desk}/app/accounts/42/conversations/113`)
    await generate.click()
    await expect
      .element(s.getByLabelText('Reply in this conversation with this message'))
      .toHaveValue(expect.stringContaining('b'.repeat(32)))
    expect(fetcher).toHaveBeenCalledWith(
      '/api/staff/tickets/issue-claim',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ accountId: 42, conversationId: 113 }),
      })
    )
  })

  it('lists tickets that need us and answers one, closing it', async () => {
    const seen: string[] = []
    const writes: { path: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method) {
        writes.push({ path, body: JSON.parse(String(init.body)) })
        return Response.json({ ok: true }, { status: 201 })
      }
      if (path.startsWith('/api/staff/tickets')) seen.push(path)
      if (path === '/api/staff/tickets/sa000000000')
        return Response.json({
          ticket,
          messages: [
            {
              id: 1,
              author: 'Reef',
              kind: 'agent',
              originBox: 'b4x9tz',
              body: 'WhatsApp link dropped.',
              at: '2026-11-24T00:00:00Z',
            },
          ],
        })
      if (path.startsWith('/api/staff/tickets'))
        return Response.json({ tickets: [ticket] })
      return Response.json({ adoptions: [] })
    })
    const s = await render(
      <QueryClientProvider client={new QueryClient()}>
        <StaffTickets />
      </QueryClientProvider>
    )
    await userEvent.click(s.getByText('Agent stopped answering'))
    await expect.element(s.getByText('WhatsApp link dropped.')).toBeVisible()
    await expect.element(s.getByText('Sent by OpenClaw')).toBeVisible()
    await expect.element(s.getByText(/Reef · Box b4x9tz/)).toBeVisible()
    await userEvent.fill(s.getByLabelText('Reply'), 'Fixed the link.')
    await userEvent.click(s.getByRole('button', { name: 'Send and close' }))
    await expect
      .poll(() => writes)
      .toEqual([
        {
          path: '/api/staff/tickets/sa000000000/messages',
          body: { body: 'Fixed the link.', state: 'closed' },
        },
      ])
    expect(seen[0]).toBe('/api/staff/tickets?state=open')
  })
})
