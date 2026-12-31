import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import type { Team } from '@/lib/console-api'

afterEach(() => vi.unstubAllGlobals())

const team = (role: 'owner' | 'admin' | 'member'): Team => ({
  account: { id: 'c7k2mq', name: 'Acme', role },
  claws: [{ name: 'b7k2mq', label: 'Sales box' }],
  seatsIncluded: null,
  members: [
    {
      uid: 'u1',
      email: 'kim@acme.example',
      name: 'Kim',
      role: 'owner',
      claws: [],
    },
    {
      uid: null,
      inviteId: 'i1',
      email: 'new@acme.example',
      name: 'new@acme.example',
      role: 'member',
      claws: [],
      invited: true,
    },
  ],
})

// Records each write; answers the team read with the same team.
function worker(
  role: 'owner' | 'admin' | 'member',
  status = 202,
  error?: string
) {
  const writes: string[] = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/me/claws') return Response.json({ claws: [] })
    if (init?.method) {
      writes.push(`${init.method} ${path} ${init.body ?? ''}`)
      return new Response(JSON.stringify(error ? { error } : { ok: true }), {
        status,
      })
    }
    if (path === '/api/me')
      return new Response(
        JSON.stringify({
          accounts: [team(role).account, { id: 'c9zzzz', name: 'Other', role }],
        })
      )
    const t = team(role)
    return new Response(
      JSON.stringify({
        role,
        boxes: [{ id: 'b7k2mq', label: 'Sales box' }],
        seatsIncluded: null,
        members: t.members.map((m) => ({ ...m, boxes: m.claws })),
      })
    )
  })
  return writes
}

describe('Live invites', () => {
  it('invites into the saved organisation on a bare team URL', async () => {
    const writes = worker('admin')
    const key = 'selected-organisation:invite-test'
    sessionStorage.setItem(key, 'c9zzzz')
    try {
      const s = await renderRoute('/team', {
        me: {
          uid: 'invite-test',
          accounts: [
            team('admin').account,
            { id: 'c9zzzz', name: 'Other', role: 'admin' },
          ],
        },
        team: team('admin'),
      })
      await userEvent.click(
        s.getByRole('button', { name: 'Invite', exact: true })
      )
      await userEvent.fill(
        s.getByRole('textbox', { name: 'Email' }),
        'lou@acme.example'
      )
      await userEvent.click(s.getByRole('button', { name: 'Send invite' }))
      await expect
        .poll(() => writes)
        .toEqual([
          'POST /api/accounts/c9zzzz/invites {"email":"lou@acme.example"}',
        ])
    } finally {
      sessionStorage.removeItem(key)
    }
  })

  it('sends an email-only invite to the Worker', async () => {
    const writes = worker('admin')
    const s = await renderRoute('/team', { team: team('admin') })
    await userEvent.click(
      s.getByRole('button', { name: 'Invite', exact: true })
    )
    await expect.element(s.getByText(/works for 24 hours/)).toBeVisible()
    await userEvent.fill(
      s.getByRole('textbox', { name: 'Email' }),
      'lou@acme.example'
    )
    await userEvent.click(s.getByRole('button', { name: 'Send invite' }))
    await expect
      .poll(() => writes)
      .toEqual([
        'POST /api/accounts/c7k2mq/invites {"email":"lou@acme.example"}',
      ])
  })

  it("shows the Worker's refusal", async () => {
    worker('admin', 400, 'enter a valid email')
    const s = await renderRoute('/team', { team: team('admin') })
    await userEvent.click(
      s.getByRole('button', { name: 'Invite', exact: true })
    )
    await userEvent.fill(s.getByRole('textbox', { name: 'Email' }), 'x@y.test')
    await userEvent.click(s.getByRole('button', { name: 'Send invite' }))
    await expect
      .element(s.getByRole('alert'))
      .toHaveTextContent('enter a valid email')
  })

  it('sends an open invite again and takes it back', async () => {
    const writes = worker('owner', 200)
    const s = await renderRoute('/team', { team: team('owner') })
    await userEvent.click(s.getByText('new@acme.example', { exact: true }))
    await userEvent.click(s.getByRole('button', { name: 'Send again' }))
    await userEvent.click(s.getByRole('button', { name: 'Take back' }))
    await expect
      .poll(() => writes.map((w) => w.split(' ').slice(0, 2).join(' ')))
      .toEqual([
        'POST /api/accounts/c7k2mq/invites/i1/resend',
        'DELETE /api/accounts/c7k2mq/invites/i1',
      ])
  })

  it('gives a User no Invite button', async () => {
    worker('member')
    const s = await renderRoute('/team', { team: team('member') })
    await expect.element(s.getByText('Kim', { exact: true })).toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Invite', exact: true }))
      .not.toBeInTheDocument()
  })
})
