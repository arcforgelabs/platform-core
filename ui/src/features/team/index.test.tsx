import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { demoTeam } from '@/lib/demo-data'

afterEach(() => vi.unstubAllGlobals())

describe('Team page', () => {
  it('lists people with a role chip, and filters, sorts and searches them', async () => {
    const s = await renderRoute('/team', { team: demoTeam })
    const names = () =>
      [...document.querySelectorAll('main li .text-strong')].map(
        (e) => e.textContent
      )
    await expect.element(s.getByText('Jordan Lee')).toBeVisible()
    await expect.element(s.getByText('Owner', { exact: true })).toBeVisible()
    const first = names()
    expect(first).toEqual([...first].sort((a, b) => a!.localeCompare(b!)))

    await userEvent.click(
      s.getByRole('button', { name: 'Filter & sort members' })
    )
    await userEvent.click(s.getByRole('menuitemradio', { name: 'Z to A' }))
    expect(names()).toEqual([...first].reverse())

    await userEvent.click(
      s.getByRole('button', { name: 'Filter & sort members' })
    )
    await userEvent.click(s.getByRole('menuitemradio', { name: 'Owners' }))
    await expect.element(s.getByText('Sam Ortiz')).not.toBeInTheDocument()
    await expect.element(s.getByText('Jordan Lee')).toBeVisible()
    await userEvent.click(
      s.getByRole('button', { name: 'Filter & sort members' })
    )
    await userEvent.click(s.getByRole('menuitemradio', { name: 'Everyone' }))

    await s.getByRole('button', { name: 'Search team members' }).click()
    await s.getByRole('searchbox').fill('priya')
    await expect.element(s.getByText('Sam Ortiz')).not.toBeInTheDocument()
    // Agent access stays in the Worker: the page has no switches.
    expect(document.querySelector('[role=switch]')).toBeNull()
  })

  it('reads the live team of the first account on /api/me', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/me/claws') return Response.json({ claws: [] })
      seen.push(path)
      const body =
        path === '/api/me'
          ? { accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'admin' }] }
          : {
              role: 'admin',
              boxes: [{ id: 'b7k2mq', label: 'Sales box' }],
              seatsIncluded: null,
              members: [
                {
                  uid: 'u1',
                  email: 'kim@acme.example',
                  name: 'Kim',
                  role: 'owner',
                  boxes: [],
                },
                {
                  uid: null,
                  inviteId: 'i1',
                  email: 'new@acme.example',
                  name: 'new@acme.example',
                  role: 'member',
                  boxes: [],
                  invited: true,
                },
              ],
            }
      return new Response(JSON.stringify(body), { status: 200 })
    })
    const s = await renderRoute('/team', {})
    await expect.element(s.getByText('Kim', { exact: true })).toBeVisible()
    expect(seen).toContain('/api/accounts/c7k2mq/team')
    await expect.element(s.getByText('Invited')).toBeVisible()
  })
})
