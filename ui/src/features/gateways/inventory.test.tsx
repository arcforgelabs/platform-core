import { renderRoute } from '@/test/render-route'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

it('does not load another organisation for a malformed Systems link', async () => {
  const paths: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    paths.push(url)
    return Response.json({}, { status: 404 })
  })
  try {
    const s = await renderRoute('/systems?account=bad', {
      claws: [],
      me: {
        email: 'member@example.test',
        accounts: [{ id: 'c7k2mq', role: 'member', name: 'Acme' }],
      },
    })
    await expect
      .element(s.getByText(/This organisation is unavailable/))
      .toBeVisible()
    expect(paths.some((path) => path.endsWith('/systems'))).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})
it('switches the device context and limits backups to authorised machines', async () => {
  vi.stubGlobal('fetch', async (url: string) =>
    url.endsWith('/systems')
      ? Response.json({
          accountId: 'c7k2mq',
          computers: [
            { computerId: 'bbc123', label: 'Sydney', backupClawId: 'bbc123' },
            { computerId: 'bef456', label: 'Tokyo', backupClawId: null },
          ],
        })
      : Response.json({}, { status: 404 })
  )
  try {
    const s = await renderRoute('/systems', {
      claws: [],
      me: {
        email: 'member@example.test',
        accounts: [{ id: 'c7k2mq', role: 'member', name: 'Acme' }],
      },
    })
    await expect
      .element(s.getByRole('heading', { name: 'Sydney' }))
      .toBeVisible()
    await expect
      .element(s.getByRole('link', { name: 'View backups' }))
      .toBeVisible()
    await s.getByRole('button', { name: 'Search systems' }).click()
    await s.getByRole('searchbox', { name: 'Search systems' }).fill('Tokyo')
    await expect
      .element(s.getByRole('heading', { name: 'Tokyo' }))
      .toBeVisible()
    await expect.element(s.getByText('bef456')).toBeVisible()
    await expect.element(s.getByText('No recent checks')).toBeVisible()
    await expect.element(s.getByText('Unknown', { exact: true })).toBeVisible()
    await expect
      .element(s.getByRole('link', { name: 'View backups' }))
      .not.toBeInTheDocument()
    await expect.element(s.getByText('Sample data')).not.toBeInTheDocument()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('shows only the selected gateway health and its newest saved backup', async () => {
  const now = Date.now()
  const at = (minutes: number) => new Date(now - minutes * 60000).toISOString()
  const key = 'c7k2mq'
  const device = {
    name: 'bbc123',
    label: 'Scout',
    account: key,
    url: 'https://example.test/',
  }
  const inventory = {
    accountId: key,
    computers: [
      { computerId: 'bbc123', label: 'Sydney', backupClawId: 'bbc123' },
      { computerId: 'bef456', label: 'Tokyo', backupClawId: null },
    ],
  }
  vi.stubGlobal('fetch', async (path: string) =>
    path.endsWith('/systems')
      ? Response.json(inventory)
      : Response.json({}, { status: 404 })
  )
  try {
    const s = await renderRoute('/systems', {
      me: {
        email: 'admin@example.test',
        accounts: [{ id: key, role: 'admin', name: 'Acme' }],
      },
      claws: [
        { ...device, account: 'cb2222', version: 'Hidden' },
        {
          ...device,
          status: 'online',
          version: '2026.12.1',
          checks: [
            { at: at(3), state: 'down' },
            { at: at(2), state: 'unknown' },
            { at: at(1), state: 'ok' },
          ],
        },
        {
          ...device,
          name: 'bef456',
          label: 'Luna',
          status: 'offline',
          checks: [{ at: at(1), state: 'down' }],
        },
      ],
      backups: [
        { claw: 'bef456', points: [{ at: at(50) }] },
        { claw: 'bbc123', points: [{ at: at(120) }, { at: at(20) }] },
      ],
    })
    await expect.element(s.getByText('2026.12.1')).toBeVisible()
    await expect.element(s.getByText('Online', { exact: true })).toBeVisible()
    await expect.element(s.getByText('20 min ago')).toBeVisible()
    await expect.element(s.getByText('Hidden')).not.toBeInTheDocument()
    expect(
      document.querySelectorAll(
        '[aria-label="Gateway checks, oldest first"] li'
      )
    ).toHaveLength(24)
    await import('@/styles/index.css')
    await page.viewport(390, 800)
    const health = s.getByRole('region', { name: 'Gateway health' })
    await expect.element(health).toBeVisible()
    expect(health.element().getBoundingClientRect().width).toBeGreaterThan(300)
    await page.viewport(1200, 800)
    await s.getByRole('button', { name: /Tokyo/ }).click()
    await expect.element(s.getByText('Offline', { exact: true })).toBeVisible()
    await expect.element(s.getByText('Last backup')).not.toBeInTheDocument()
    await expect.element(s.getByText('2026.12.1')).not.toBeInTheDocument()
    await expect.element(s.getByText('50 min ago')).not.toBeInTheDocument()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('marks stale probes unknown, hides ungranted backups and refreshes the gateway', async () => {
  const requests: string[] = []
  const key = 'c7k2mq'
  const device = {
    name: 'bbc123',
    label: 'Scout',
    account: key,
    url: 'https://example.test/',
    status: 'online',
  }
  vi.stubGlobal('fetch', async (path: string) => {
    requests.push(path)
    if (path.endsWith('/systems'))
      return Response.json({
        accountId: key,
        computers: [
          { computerId: device.name, label: 'Sydney', backupClawId: null },
        ],
      })
    if (path === '/api/me/claws')
      return Response.json({
        claws: [
          {
            ...device,
            checks: [{ at: new Date().toISOString(), state: 'ok' }],
          },
        ],
      })
    return Response.json({}, { status: 404 })
  })
  try {
    const s = await renderRoute('/systems', {
      me: {
        email: 'member@example.test',
        accounts: [{ id: key, role: 'member', name: 'Acme' }],
      },
      claws: [
        {
          ...device,
          checks: [
            { at: new Date(Date.now() - 600000).toISOString(), state: 'ok' },
          ],
        },
      ],
    })
    await expect.element(s.getByText('Unknown', { exact: true })).toBeVisible()
    await expect.element(s.getByText('Last check 10 min ago')).toBeVisible()
    await s.getByRole('button', { name: 'Refresh devices' }).click()
    await expect.element(s.getByText('Online', { exact: true })).toBeVisible()
    expect(requests).not.toContain('/api/backups')
  } finally {
    vi.unstubAllGlobals()
  }
})
