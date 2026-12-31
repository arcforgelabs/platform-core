import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'

afterEach(() => vi.unstubAllGlobals())

const backups = [
  {
    claw: 'cz9x90',
    label: 'Team server',
    state: 'on',
    every: '6 h',
    keeps: '30 days',
    points: [],
  },
]

describe('Settings > Agents > Support access', () => {
  it('allows support for a chosen time, then ends it, and says the box job must run', async () => {
    const writes: { method: string; path: string; body: unknown }[] = []
    let grant: {
      until: string | null
      reason: string
      granted_by: string
    } | null = null
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method) {
        const body = JSON.parse(String(init.body))
        writes.push({ method: init.method, path, body })
        grant =
          init.method === 'PUT'
            ? { until: body.until, reason: body.reason, granted_by: 'u1' }
            : // The Worker keeps an ended grant with no end time.
              { until: null, reason: '', granted_by: 'u1' }
        return Response.json({ state: 'queued' }, { status: 202 })
      }
      return Response.json({
        grant,
        job: writes.length ? { state: 'queued' } : null,
        events: writes.map((w, i) => ({
          actor_uid: 'u1',
          action: w.method === 'PUT' ? 'support.grant' : 'support.end',
          at: Date.now() - i,
        })),
      })
    })
    const s = await renderRoute('/settings/agents', { backups })
    await expect.element(s.getByText('Closed')).toBeVisible()
    await s
      .getByRole('button', { name: 'Allow support access for Team server' })
      .click()
    const dialog = s.getByRole('dialog', {
      name: 'Support access — Team server',
    })
    await expect.element(dialog).toBeVisible()
    // No end button while nothing is open.
    expect(
      s.getByRole('button', { name: 'End support access now' }).elements()
    ).toHaveLength(0)

    await userEvent.click(s.getByRole('button', { name: '4 hours' }))
    await userEvent.fill(
      s.getByLabelText('Reason (no private details)'),
      'Look at the update'
    )
    const before = Date.now()
    await userEvent.click(s.getByRole('button', { name: 'Allow support' }))
    await expect.poll(() => writes[0]?.method).toBe('PUT')
    expect(writes[0].path).toBe('/api/claws/cz9x90/support')
    const sent = writes[0].body as { until: string; reason: string }
    expect(sent.reason).toBe('Look at the update')
    const ms = Date.parse(sent.until) - before
    expect(ms).toBeGreaterThan(4 * 3600_000 - 5000)
    expect(ms).toBeLessThan(4 * 3600_000 + 5000)
    await expect
      .element(s.getByText('Saved. The box job is queued.'))
      .toBeVisible()
    await expect
      .element(dialog.getByText('Change waits for the box'))
      .toBeVisible()
    await expect.element(dialog.getByText(/^Open until /)).toBeVisible()

    await userEvent.click(
      s.getByRole('button', { name: 'End support access now' })
    )
    await expect.poll(() => writes[1]?.method).toBe('DELETE')
    await expect.element(dialog.getByText('Closed')).toBeVisible()
    await expect.element(dialog.getByText('Ended')).toBeVisible()
  })

  it('keeps the 7 days choice inside the 7 day limit', async () => {
    const writes: { until: string }[] = []
    vi.stubGlobal('fetch', async (_path: string, init?: RequestInit) => {
      if (init?.method) {
        writes.push(JSON.parse(String(init.body)))
        return Response.json({ state: 'queued' }, { status: 202 })
      }
      return Response.json({ grant: null, job: null, events: [] })
    })
    const s = await renderRoute('/settings/agents', { backups })
    await s
      .getByRole('button', { name: 'Allow support access for Team server' })
      .click()
    await userEvent.click(s.getByRole('button', { name: '7 days' }))
    await userEvent.fill(s.getByLabelText('Reason (no private details)'), 'x')
    const before = Date.now()
    await userEvent.click(s.getByRole('button', { name: 'Allow support' }))
    await expect.poll(() => writes.length).toBe(1)
    expect(Date.parse(writes[0].until) - before).toBeLessThan(7 * 24 * 3600_000)
  })

  it('shows the row with no agents to manage', async () => {
    const s = await renderRoute('/settings/agents', { backups: [] })
    await expect.element(s.getByText('No agents you manage.')).toBeVisible()
  })
})
