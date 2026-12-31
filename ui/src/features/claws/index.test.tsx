import '@/styles/index.css'
import { renderRoute } from '@/test/render-route'
import { onTestFinished, afterEach, describe, expect, it, vi } from 'vitest'
import { page as browserPage, userEvent } from 'vitest/browser'
import type { Claw } from '@/lib/api'

async function desktop() {
  const { innerWidth, innerHeight } = window
  await browserPage.viewport(1280, 900)
  onTestFinished(() => browserPage.viewport(innerWidth, innerHeight))
}
const claws: Claw[] = [
  {
    name: 'acme',
    label: 'Acme assistant',
    url: 'https://acme.example.test/',
    status: 'online',
  },
]

describe('Agents page', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('opens the profile for an update reported by the gateway', async () => {
    await desktop()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url === '/api/backups'
            ? [
                {
                  claw: 'acme',
                  state: 'on',
                  points: [],
                  update: { state: 'queued', at: new Date().toISOString() },
                },
              ]
            : []
        )
      )
    )
    const screen = await renderRoute('/agents', { claws })
    await screen
      .getByRole('button', { name: 'Updating Acme assistant' })
      .click()
    await expect
      .element(screen.getByRole('complementary', { name: 'Agent details' }))
      .toBeVisible()
    await expect
      .element(screen.getByText('Update queued').first())
      .toBeVisible()
  })

  it('labels paired Local and Cloud agents in details', async () => {
    await desktop()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url.endsWith('/removal')
            ? { removal: null }
            : url.endsWith('/c7k2mq/local-gateways')
              ? [{ id: 'g1', name: 'studio-box', paired_at: 1 }]
              : []
        )
      )
    )
    const s = await renderRoute('/agents', {
      claws: [{ ...claws[0], account: 'c7k2mq' }],
      me: {
        uid: 'viewer',
        email: 'jordan@acme.example',
        name: 'Jordan',
        accountsUrl: null,
        accounts: [
          { id: 'c7k2mq', name: 'Acme', role: 'owner' },
          { id: 'd8m3nr', name: 'Beta', role: 'member' },
        ],
      },
    })
    await expect.element(s.getByText('Acme assistant')).toBeVisible()
    await expect
      .element(s.getByRole('heading', { name: 'studio-box' }))
      .toBeVisible()
    await s.getByRole('heading', { name: 'studio-box' }).click()
    await expect
      .element(s.getByText('Paired', { exact: true }).last())
      .toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Local agent' }))
      .toBeVisible()
    expect(
      s.getByText('Paired', { exact: true }).last().element().closest('header')
        ?.textContent
    ).toContain('studio-box')
    await s.getByRole('heading', { name: 'Acme assistant' }).first().click()
    await expect
      .element(s.getByRole('button', { name: 'Local agent' }))
      .not.toBeInTheDocument()
    await expect
      .element(s.getByText('Cloud agent', { exact: true }).last())
      .toBeVisible()
    await expect
      .element(s.getByText('Online', { exact: true }).last())
      .toBeVisible()
    await s.getByRole('button', { name: 'Close details' }).click()
    await expect
      .element(s.getByRole('link', { name: 'Open studio-box' }))
      .not.toBeInTheDocument()
    await expect
      .element(s.getByRole('heading', { name: 'Local Gateways' }))
      .not.toBeInTheDocument()
    await s.getByRole('button', { name: 'More ways to add an agent' }).click()
    await expect
      .element(s.getByRole('menuitem', { name: 'Import agent' }))
      .toHaveAttribute('href', '/agents?tool=import')
    await userEvent.keyboard('{Escape}')
    await s.getByRole('heading', { name: 'studio-box' }).first().hover()
    await s.getByRole('button', { name: 'More for studio-box' }).click()
    await expect
      .element(s.getByRole('menuitem', { name: 'Set as primary' }))
      .toBeVisible()
    for (const name of ['Avatar', 'Copy agent link'])
      expect(s.getByRole('menuitem', { name }).elements()).toHaveLength(0)
    for (const name of ['View profile', 'Remove', 'Disconnect', 'Reconnect'])
      expect(s.getByRole('menuitem', { name }).elements()).toHaveLength(0)
    await userEvent.keyboard('{Escape}')
    await s.getByRole('heading', { name: 'studio-box' }).first().click()
    for (const name of [
      'Change avatar for studio-box',
      'Copy URL for studio-box',
    ])
      await expect.element(s.getByRole('button', { name })).toBeVisible()
    await s.getByRole('button', { name: 'Unpair agent' }).click()
    await expect
      .element(
        s.getByRole('alertdialog', { name: 'Unpair studio-box from Acme?' })
      )
      .toBeVisible()
    await s.getByRole('button', { name: 'Cancel' }).click()
    expect(
      vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')
    ).toBe(false)
  })

  it('scopes cloud, Local and backup links on switching organisations', async () => {
    const fetcher = vi.fn(async (url: string) =>
      Response.json(
        url.endsWith('/removal')
          ? { removal: null }
          : url.endsWith('/c7k2mq/local-gateways')
            ? [{ id: 'g1', name: 'Office gateway', paired_at: 1 }]
            : []
      )
    )
    vi.stubGlobal('fetch', fetcher)
    const s = await renderRoute('/agents', {
      claws: [
        { ...claws[0], account: 'c7k2mq' },
        {
          ...claws[0],
          name: 'studio',
          label: 'Studio helper',
          account: 'cz9x90',
        },
        { ...claws[0], name: 'untagged', label: 'Legacy agent' },
      ],
      backups: [{ claw: 'acme', label: 'Acme assistant', points: [] }],
      me: {
        uid: 'viewer',
        email: 'switch@example.test',
        name: 'Jordan',
        accountsUrl: null,
        accounts: [
          { id: 'c7k2mq', name: 'Acme', role: 'owner' },
          { id: 'cz9x90', name: 'Studio', role: 'owner' },
        ],
      },
    })
    await expect.element(s.getByText('Acme assistant')).toBeVisible()
    await expect.element(s.getByText('Office gateway')).toBeVisible()
    expect(s.getByText('Studio helper').elements()).toHaveLength(0)
    expect(s.getByText('Legacy agent').elements()).toHaveLength(0)
    expect(
      fetcher.mock.calls.some(([url]) => url.includes('cz9x90/local-gateways'))
    ).toBe(false)
    await s.getByRole('button', { name: 'Open navigation' }).click()
    await s.getByRole('button', { name: 'Acme', exact: true }).click()
    await s.getByRole('menuitem', { name: 'Studio' }).click()
    await expect.element(s.getByText('Studio helper')).toBeVisible()
    expect(s.getByText('Acme assistant').elements()).toHaveLength(0)
    expect(s.getByText('Office gateway').elements()).toHaveLength(0)
    await s.router.navigate({ to: '/agents', search: { backup: 'acme' } })
    await expect
      .element(s.getByText('Backups are not available for this agent.'))
      .toBeVisible()
  })
  it('keeps link hover brief and confirms a real clipboard result', async () => {
    await desktop()
    const url = 'https://acme.example.test/agent?view=chat'
    const write = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Clipboard unavailable'))
    const s = await renderRoute('/agents', { claws: [{ ...claws[0], url }] })
    await s.getByRole('button', { name: 'Agent details' }).click()
    const copy = s.getByRole('button', { name: 'Copy URL for Acme assistant' })
    await expect
      .element(s.getByText(url, { exact: true }))
      .not.toBeInTheDocument()
    await copy.hover()
    expect(s.getByRole('tooltip').elements()).toHaveLength(0)
    await expect.element(s.getByRole('tooltip')).toHaveTextContent('Copy link')
    await expect.element(s.getByRole('tooltip')).not.toHaveTextContent(url)
    await expect.element(copy).toHaveTextContent('acme.example.test')
    await copy.getByText('acme.example.test').click()
    expect(write).toHaveBeenLastCalledWith(url)
    await expect
      .element(
        s
          .getByRole('complementary', { name: 'Agent details' })
          .getByRole('status')
      )
      .toHaveTextContent('Link copied')
    await expect
      .element(
        s
          .getByRole('complementary', { name: 'Agent details' })
          .getByRole('status')
      )
      .toBeEmptyDOMElement()
    await copy.click()
    await expect
      .element(
        s
          .getByRole('complementary', { name: 'Agent details' })
          .getByRole('status')
      )
      .toHaveTextContent('Could not copy link')
  })

  it('exposes health and backup details to keyboard users', async () => {
    let returnBackups!: () => void
    const pending = new Promise<void>((resolve) => {
      returnBackups = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url !== '/api/backups') return Response.json([])
        await pending
        return Response.json([
          {
            claw: 'acme',
            state: 'off',
            points: [{ at: new Date().toISOString() }],
          },
        ])
      })
    )
    const s = await renderRoute('/agents', {
      claws: [
        {
          ...claws[0],
          status: 'offline',
          version: '2026.12.3',
          checks: [{ at: '2026-12-12T00:00:00Z', state: 'ok' }],
        },
      ],
    })
    await s.getByRole('button', { name: 'Agent details' }).click()
    await expect
      .element(
        s.getByRole('button', {
          name: /Open notification for .*Gateway offline/,
        })
      )
      .toBeVisible()

    await expect
      .element(s.getByRole('button', { name: 'Loading backup status' }))
      .toBeVisible()
    returnBackups()
    const backup = s.getByRole('button', {
      name: 'Scheduled backups off. Last backup just now',
    })
    await expect.element(backup).toBeVisible()
    for (let i = 0; i < 24 && document.activeElement !== backup.element(); i++)
      await userEvent.tab()
    await expect.element(backup).toHaveFocus()
    const tooltip = s.getByRole('tooltip')
    await expect.element(tooltip).toHaveTextContent('Last backup just now')
    await userEvent.keyboard('{Escape}')
    await expect.element(tooltip).not.toBeInTheDocument()
    await userEvent.keyboard('{Enter}')
    await expect.element(tooltip).toHaveTextContent('Last backup just now')
  })

  it('waits for a fresh ready report before reopening a disconnected local agent', async () => {
    await desktop()
    let ready = false
    let complete!: () => void
    const wait = new Promise<void>((resolve) => {
      complete = resolve
    })
    const path = '/api/accounts/c7k2mq/local-gateways'
    const fetcher = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === path + '/shared/remote') {
        await wait
        ready = true
        return Response.json({})
      }
      return Response.json(
        url === path
          ? [
              {
                id: 'shared',
                name: 'Studio Mac',
                paired_at: 1,
                remote: {
                  status: ready ? 'ready' : 'paused',
                  lastSeen: null,
                  canOpen: ready,
                  canManage: true,
                  enabled: ready,
                  revision: ready ? 3 : 2,
                  readyForMs: ready ? 45000 : 0,
                },
              },
            ]
          : []
      )
    })
    vi.stubGlobal('fetch', fetcher)
    const page = await renderRoute('/agents', {
      claws,
      me: {
        uid: 'viewer',
        email: 'jordan@acme.example',
        name: 'Jordan',
        accountsUrl: null,
        accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
      },
    })
    await page.getByRole('heading', { name: 'Studio Mac' }).hover()
    await page.getByRole('button', { name: 'Reconnect Studio Mac' }).click()
    await expect
      .element(page.getByRole('status', { name: 'Connecting Studio Mac' }))
      .toBeVisible()
    const link = page.getByRole('link', { name: 'Open Studio Mac' })
    expect(link.elements()).toHaveLength(0)
    expect(fetcher).toHaveBeenCalledWith(
      path + '/shared/remote',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: true, revision: 2 }),
      })
    )
    complete()
    await expect.element(link).toHaveAttribute('href', path + '/shared/open')
  })

  it('uses an account-scoped browser launch only for a ready Local agent', async () => {
    await desktop()
    let refetchUnavailable = false
    const readinessTimer = vi.spyOn(window, 'setTimeout')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        refetchUnavailable && url.endsWith('/local-gateways')
          ? Response.json({ error: 'temporary failure' }, { status: 503 })
          : Response.json(
              url.endsWith('/local-gateways')
                ? [
                    {
                      id: 'shared',
                      name: 'Acme assistant',
                      paired_at: 1,
                      remote: {
                        status: 'ready',
                        lastSeen: null,
                        canOpen: true,
                        canManage: true,
                        enabled: true,
                        revision: 1,
                        readyForMs: 45_000,
                      },
                    },
                  ]
                : []
            )
      )
    )
    const page = await renderRoute('/agents', {
      claws,
      me: {
        uid: 'viewer',
        email: 'jordan@acme.example',
        name: 'Jordan',
        accountsUrl: null,
        accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
      },
    })
    const open = page.getByRole('link', { name: 'Open Acme assistant' })
    await expect
      .poll(() => open.elements().map((link) => link.getAttribute('href')))
      .toEqual([
        claws[0].url,
        '/api/accounts/c7k2mq/local-gateways/shared/open',
      ])
    await page.getByRole('heading', { name: 'Acme assistant' }).last().hover()
    await page
      .getByRole('button', { name: 'More for Acme assistant' })
      .last()
      .click()
    await expect
      .element(page.getByRole('menuitem', { name: 'Disconnect' }))
      .toBeVisible()
    expect(
      page.getByRole('menuitem', { name: 'View profile' }).elements()
    ).toHaveLength(0)
    await userEvent.keyboard('{Escape}')
    expect(
      page
        .getByRole('heading', { name: 'Acme assistant', exact: true })
        .elements()
    ).toHaveLength(2)
    await page.getByRole('heading', { name: 'Acme assistant' }).last().click()
    const copy = page.getByRole('button', { name: 'Copy error details' })
    expect(copy.elements()).toHaveLength(0)
    refetchUnavailable = true
    const expiry = readinessTimer.mock.calls.find(
      ([handler, delay]) =>
        typeof handler === 'function' &&
        delay != null &&
        delay > 40_000 &&
        delay <= 45_000
    )?.[0]
    expect(typeof expiry).toBe('function')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    if (typeof expiry === 'function') expiry()
    await expect
      .element(page.getByText('Remote unavailable', { exact: true }).last())
      .toBeVisible()
    const write = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Blocked'))
    expect(page.getByText(/Remote access is on/).elements()).toHaveLength(0)
    await copy.click()
    await expect
      .element(page.getByText('Error details copied'))
      .toHaveClass('sr-only')
    expect(write).toHaveBeenCalledWith(
      [
        'Arc Forge Console — Local agent — Remote unavailable',
        'Remote access is on, but the Console can’t reach this agent. Check that its computer is online and OpenClaw is running.',
        'No check-in recorded.',
      ].join('\n')
    )
    await copy.click()
    await expect
      .element(page.getByRole('textbox', { name: 'Error details' }))
      .toHaveValue(write.mock.calls[0][0])
    expect(open.elements().map((link) => link.getAttribute('href'))).toEqual([
      claws[0].url,
    ])
    await page.getByRole('button', { name: /Filter & sort/ }).click()
    await page.getByRole('button', { name: /Status All agents/ }).click()
    await page.getByRole('menuitemradio', { name: 'Offline 1' }).click()
    await expect
      .element(page.getByText('Remote unavailable', { exact: true }).last())
      .toBeVisible()
  })

  it('copies a local check-in in UTC without account or agent data', async () => {
    const write = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue(undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url.endsWith('/local-gateways')
            ? [
                {
                  id: 'private-id',
                  name: 'Studio',
                  paired_at: 1,
                  remote: {
                    status: 'unavailable',
                    enabled: true,
                    lastSeen: Date.parse('2026-12-28T11:46:12Z'),
                    canOpen: false,
                    canManage: true,
                    revision: 3,
                    readyForMs: 0,
                  },
                },
              ]
            : []
        )
      )
    )
    const s = await renderRoute('/agents', {
      claws: [],
      me: {
        uid: 'viewer',
        email: 'jordan@acme.example',
        name: 'Jordan',
        accountsUrl: null,
        accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
      },
    })
    await s.getByRole('heading', { name: 'Studio' }).hover()
    await s
      .getByRole('button', { name: 'Copy offline error for Studio' })
      .click()
    await s.getByRole('heading', { name: 'Studio' }).click()
    await s.getByRole('button', { name: 'Copy error details' }).click()
    expect(write).toHaveBeenCalledTimes(2)
    expect(write.mock.calls[1][0]).toBe(write.mock.calls[0][0])
    const details = write.mock.calls[0][0]
    expect(details).toContain('Last check-in (UTC) 2026-12-28T11:46:12.000Z')
    expect(details).not.toMatch(/Studio|private-id|c7k2mq|Acme|Jordan/i)
  })

  it('keeps Open links independent on gallery cards', async () => {
    const agents: Claw[] = [
      ...claws,
      { name: 'ops', label: 'Acme ops', url: 'https://ops.example.test/' },
    ]
    const s = await renderRoute('/agents', {
      me: {
        uid: 'viewer',
        email: 'member@example.test',
        name: 'Member',
        accountsUrl: null,
        accounts: [{ id: 'c7k2mq', role: 'member', name: 'Acme' }],
      },
      claws: agents.map((a) => ({ ...a, account: 'c7k2mq' })),
    })

    for (const agent of agents) {
      const open = s.getByRole('link', { name: `Open ${agent.label}` })
      const label = open.getByText('Open', { exact: true })
      const other = agents.find((candidate) => candidate !== agent)!
      const otherLabel = s.getByRole('link', { name: `Open ${other.label}` })

      await s.getByRole('button', { name: /Filter & sort/ }).hover()
      const menu = s.getByRole('button', { name: 'More for ' + agent.label })
      for (const control of [open, menu]) {
        await expect
          .element(control)
          .toHaveStyle({ opacity: '0', pointerEvents: 'none' })
        expect(
          getComputedStyle(control.element()).backgroundColor
        ).not.toContain(' / ')
      }
      await expect.element(label).toHaveStyle({ opacity: '0' })
      await s.getByRole('heading', { name: agent.label }).hover()
      await expect.element(open).toHaveStyle({ opacity: '1' })
      await expect.element(menu).toHaveStyle({ opacity: '1' })
      await open.hover()
      await expect
        .poll(() => {
          const el = label.element()
          return el.clientWidth > 0 && el.clientWidth >= el.scrollWidth
        })
        .toBe(true)
      await expect.element(otherLabel).toHaveStyle({ opacity: '0' })
      await expect
        .element(otherLabel.getByText('Open', { exact: true }))
        .toHaveStyle({ opacity: '0' })
      await expect.element(open).toHaveAttribute('href', agent.url)
      await expect.element(open).toHaveAttribute('target', '_blank')
    }
  })

  it('shows a stale report in the inbox and disables rename', async () => {
    await desktop()
    const s = await renderRoute('/agents', {
      claws: [{ ...claws[0], account: 'c7k2mq', connection: 'stale' }],
      me: {
        uid: 'viewer',
        email: 'owner@acme.example',
        name: 'Owner',
        accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
      },
      backups: [],
    })
    await s.getByRole('button', { name: 'Agent details' }).click()
    await s
      .getByRole('button', {
        name: 'Open notification for Acme assistant: Connection lost',
      })
      .click()
    const notice = s.getByRole('dialog', { name: 'Connection lost' })
    await expect
      .element(notice.getByText(/Settings are read-only/))
      .toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect
      .element(s.getByRole('button', { name: 'Rename' }))
      .toBeDisabled()
    await s.getByRole('button', { name: 'Close details' }).click()
    const nav = s.getByRole('button', { name: 'Open navigation' })
    if (nav.elements().length) await nav.click()
    const inbox = s
      .getByRole('button', { name: 'Inbox, 1 notification' })
      .first()
    const search = s
      .getByRole('button', { name: 'Search', exact: true })
      .first()
    const previous = inbox.element().closest('li')?.previousElementSibling
    if (inbox.element().closest('[data-mobile="true"]')) {
      expect(previous?.querySelector('a')?.getAttribute('href')).toBe('/')
      expect(
        previous?.previousElementSibling
          ?.querySelector('a')
          ?.getAttribute('href')
      ).toBe('/create-agent')
      expect(previous?.previousElementSibling?.previousElementSibling).toBe(
        search.element().closest('li')
      )
    } else {
      expect(previous).toBe(search.element().closest('li'))
    }
    await inbox.click()
    await expect
      .element(s.getByText('Connection lost', { exact: true }))
      .toBeVisible()
    await s
      .getByRole('menuitem', { name: /Acme assistant.*Connection lost/ })
      .click()
    await expect
      .element(notice.getByText(/Settings are read-only/))
      .toBeVisible()
  })
  it('reveals Open when the link receives keyboard focus', async () => {
    const s = await renderRoute('/agents', { claws })
    const open = s.getByRole('link', { name: 'Open Acme assistant' })
    const label = open.getByText('Open', { exact: true })
    await expect.element(label).toHaveStyle({ opacity: '0' })
    for (let i = 0; i < 20 && document.activeElement !== open.element(); i++)
      await userEvent.tab()
    await expect.element(open).toHaveFocus()
    await expect.element(label).toHaveStyle({ opacity: '1' })
  })

  it('renames from the selected profile', async () => {
    const account = { id: 'c7k2mq', name: 'Acme', role: 'owner' }
    const agent = { ...claws[0], account: account.id }
    const waiting = {
      ...agent,
      nameUpdate: { target: 'ACME bot 2', state: 'pending' },
    }
    const put = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/me/claws') return Response.json({ claws: [waiting] })
      return Response.json({
        ...JSON.parse(String(init?.body)),
        pending: true,
      })
    })
    vi.stubGlobal('fetch', put)
    const s = await renderRoute('/agents', {
      claws: [agent],
      me: {
        uid: 'viewer',
        email: 'owner@acme.example',
        name: 'An owner',
        accounts: [account],
      },
      backups: [],
    })
    // One link per card: the Open button, not the whole card.
    await expect
      .element(s.getByRole('link', { name: 'Open Acme assistant' }))
      .toBeVisible()
    expect(
      s
        .getByRole('link')
        .elements()
        .filter((a) => a.getAttribute('href') === claws[0].url)
    ).toHaveLength(1)
    const more = s.getByRole('button', { name: 'More for Acme assistant' })
    await expect
      .element(s.getByRole('button', { name: 'Rename Acme assistant' }))
      .not.toBeInTheDocument()
    await s.getByRole('heading', { name: 'Acme assistant' }).hover()
    await more.click()
    await userEvent.keyboard('{Escape}')
    await s.getByRole('heading', { name: 'Acme assistant' }).first().click()
    const rename = s.getByRole('button', { name: 'Rename', exact: true })
    await rename.click()
    const field = s.getByRole('textbox', { name: 'Name of Acme assistant' })
    await expect.element(field).toHaveFocus()
    await field.fill('Cancelled')
    await userEvent.keyboard('{Escape}')
    await expect.element(rename).toHaveFocus()
    expect(put).not.toHaveBeenCalledWith(
      '/api/claws/acme/label',
      expect.anything()
    )
    await userEvent.keyboard('{Enter}')
    await field.fill('ACME bot 2')
    await userEvent.keyboard('{Enter}')
    await expect.element(rename).toHaveFocus()
    await expect
      .element(s.getByRole('heading', { name: 'Acme assistant' }).first())
      .toBeVisible()
    await expect.element(s.getByText('Saving “ACME bot 2”')).toBeVisible()
    expect(put).toHaveBeenCalledWith(
      '/api/claws/acme/label',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ label: 'ACME bot 2' }),
      })
    )
  })

  it('keeps Rename out of a member’s menu', async () => {
    const account = { id: 'c7k2mq', name: 'Acme', role: 'member' }
    const s = await renderRoute('/agents', {
      claws: [{ ...claws[0], account: account.id }],
      me: {
        uid: 'viewer',
        email: 'member@acme.example',
        name: 'A member',
        accounts: [account],
      },
      backups: [],
    })
    await expect.element(s.getByText('Acme assistant')).toBeVisible()
    await s.getByRole('heading', { name: 'Acme assistant' }).first().hover()
    await s.getByRole('button', { name: 'More for Acme assistant' }).click()
    await expect
      .element(s.getByRole('menuitem', { name: 'Rename' }))
      .not.toBeInTheDocument()
  })

  it('changes the avatar from the selected portrait, outside the menu', async () => {
    await desktop()
    const put = vi.fn(async (_url: string, init?: RequestInit) =>
      Response.json(JSON.parse(String(init?.body)))
    )
    vi.stubGlobal('fetch', put)
    const s = await renderRoute('/agents', {
      claws: [
        {
          ...claws[0],
          account: 'c7k2mq',
          appearance: { style: 'pixel', palette: 'blue', mascot: 'cat' },
        },
      ],
      me: {
        uid: 'viewer',
        email: 'member@example.test',
        name: 'Member',
        accountsUrl: null,
        accounts: [{ id: 'c7k2mq', role: 'member', name: 'Acme' }],
      },
      backups: [
        {
          claw: 'acme',
          label: 'Acme assistant',
          state: 'on',
          every: '6 h',
          keeps: '30 days',
          points: [],
        },
      ],
    })
    await s.getByRole('heading', { name: 'Acme assistant' }).first().hover()
    await s.getByRole('button', { name: 'More for Acme assistant' }).click()
    await expect
      .element(s.getByRole('menuitem', { name: 'View profile' }))
      .not.toBeInTheDocument()
    for (const gone of [
      'Avatar',
      'Copy agent link',
      'Support access',
      'Ticket access',
      'Change mascot',
    ])
      expect(s.getByRole('menuitem', { name: gone }).elements()).toHaveLength(0)
    expect(
      s.getByRole('menuitem', { name: 'View backups' }).elements()
    ).toHaveLength(0)
    expect(
      s.getByRole('menuitem', { name: 'Update OpenClaw' }).elements()
    ).toHaveLength(0)
    await userEvent.keyboard('{Escape}')
    await s.getByRole('heading', { name: 'Acme assistant' }).first().click()
    await s
      .getByRole('button', { name: 'Change avatar for Acme assistant' })
      .click()
    await expect
      .element(s.getByRole('radio', { name: 'Cat' }))
      .toHaveAttribute('aria-checked', 'true')
    await s.getByRole('radio', { name: 'Owl' }).click()
    await expect.element(s.getByRole('dialog')).not.toBeInTheDocument()
    expect(put).toHaveBeenCalledWith(
      '/api/claws/acme/mascot',
      expect.objectContaining({ method: 'PUT', body: '{"mascot":"owl"}' })
    )
    await expect
      .poll(() =>
        s.container
          .querySelector('canvas[data-mascot]')
          ?.getAttribute('data-mascot')
      )
      .toBe('owl')
  })

  it('offers support about an offline agent to a member', async () => {
    const post = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ ticket: { id: 's000000000', account: 'c7k2mq' } })
    )
    // The person is on two accounts; the ticket goes to the box's own one.
    const user = await renderRoute('/agents?account=c7k2mq', {
      claws: [{ ...claws[0], status: 'offline', account: 'c7k2mq' }],
      backups: [],
      me: {
        uid: 'viewer',
        email: 'jordan@acme.example',
        name: 'jordan',
        accountsUrl: null,
        accounts: [
          { id: 'c9zzzz', name: 'Other', role: 'member' },
          { id: 'c7k2mq', name: 'Acme', role: 'member' },
        ],
      },
    })
    await user.getByRole('heading', { name: 'Acme assistant' }).first().hover()
    await user.getByRole('button', { name: 'More for Acme assistant' }).click()
    await expect
      .element(user.getByRole('menuitem', { name: 'View profile' }))
      .not.toBeInTheDocument()
    expect(
      user.getByRole('menuitem', { name: 'Avatar' }).elements()
    ).toHaveLength(0)
    await userEvent.keyboard('{Escape}')
    await user.getByRole('heading', { name: 'Acme assistant' }).first().click()
    await user
      .getByRole('link', { name: 'Support', exact: true })
      .last()
      .click()
    const sheet = user.getByRole('button', {
      name: 'Remove agent from request',
    })
    await expect.element(sheet).toHaveTextContent('Acme assistant')
    vi.stubGlobal('fetch', post)
    await user.getByLabelText('What went wrong?').fill('It does not answer.')
    await user.getByRole('button', { name: 'Send request' }).click()
    await expect.poll(() => post.mock.calls.length).toBeGreaterThan(0)
    const [url, init] = post.mock.calls.find(
      ([, init]) => init?.method === 'POST'
    ) as unknown as [string, RequestInit]
    expect(url).toBe('/api/accounts/c7k2mq/tickets')
    expect(JSON.parse(String(init.body))).toEqual({
      body: 'It does not answer.',
      box: 'acme',
    })
    await expect.element(sheet).not.toBeInTheDocument()
  })

  it('shows no update line on the card for now', async () => {
    const box = {
      claw: 'acme',
      label: 'Acme assistant',
      state: 'on',
      every: '6 h',
      keeps: '7 daily, 4 weekly, 12 monthly',
      points: [],
    }
    const s = await renderRoute('/agents', {
      claws,
      backups: [
        {
          ...box,
          job: { kind: 'update', state: 'running' },
          update: { state: 'running', at: '2026-11-18T08:00:00Z' },
        },
      ],
    })
    await expect
      .element(s.getByRole('heading', { name: 'Acme assistant' }).first())
      .toBeVisible()
    // 24 Nov 2026: no update line until updates are worked out.
    expect(s.getByText('OpenClaw update running').elements()).toHaveLength(0)
  })

  it('tells a person with no agents how to get one', async () => {
    const s = await renderRoute('/agents', {
      claws: [],
      me: {
        uid: 'viewer',
        email: 'jordan@acme.example',
        name: 'Jordan',
        accountsUrl: null,
        accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
      },
    })
    await expect.element(s.getByText('Create your first agent.')).toBeVisible()
    await expect
      .element(s.getByRole('link', { name: 'Create agent' }))
      .toHaveAttribute('href', '/create-agent?account=c7k2mq')
    await s.getByRole('link', { name: 'Create agent' }).click()
    await expect
      .element(s.getByRole('heading', { name: 'Create an agent' }))
      .toBeVisible()
  })

  it('counts an agent that reports no status as unknown, not offline', async () => {
    const quiet: Claw[] = [
      { name: 'ops', label: 'Acme ops', url: 'https://ops.example.test/' },
    ]
    const s = await renderRoute('/agents', { claws: quiet })
    await s.getByRole('button', { name: /Filter & sort/ }).click()
    await s.getByRole('button', { name: /Status All agents/ }).click()
    await expect
      .element(s.getByRole('menuitemradio', { name: /^Offline\s*0$/ }))
      .toBeVisible()
    await s.getByRole('menuitemradio', { name: /^Status unknown\s*1$/ }).click()
    await expect.element(s.getByText('Acme ops')).toBeVisible()
  })

  it('filters cards by agent name and clears the search', async () => {
    const two: Claw[] = [
      ...claws,
      { name: 'ops', label: 'Acme ops', url: 'https://ops.example.test/' },
    ]
    const s = await renderRoute('/agents', { claws: two })
    const field = s.getByRole('searchbox', { name: 'Search agents' })
    const trigger = s.getByRole('button', { name: 'Search agents' })
    await expect.element(field).not.toBeInTheDocument()
    await trigger.click()
    await expect.element(field).toHaveFocus()
    await field.fill('OPS')
    await userEvent.keyboard('{Escape}')
    await expect.element(field).not.toBeInTheDocument()
    await expect.element(s.getByText('Acme ops')).toBeVisible()
    await expect.element(s.getByText('Acme assistant')).not.toBeInTheDocument()
    await trigger.click()
    await field.fill('')
    await expect.element(s.getByText('Acme assistant')).toBeVisible()
  })

  it('suggests two-step sign-in once, and Skip hides it', async () => {
    localStorage.removeItem('two-step-nudge')
    const me = {
      email: 'jordan@acme.example',
      name: 'jordan',
      accountsUrl: 'https://accounts.example.test/realms/arcforge/account',
    }
    const s = await renderRoute('/agents', { claws, me })
    await expect
      .element(s.getByRole('link', { name: 'Set up' }))
      .toHaveAttribute('href', '/settings/security')
    await s.getByRole('button', { name: 'Skip' }).click()
    await expect
      .element(s.getByText('Turn on two-step sign-in.'))
      .not.toBeInTheDocument()
    expect(localStorage.getItem('two-step-nudge')).toBe('done')
  })

  it('asks again when the person becomes an Owner', async () => {
    localStorage.setItem('two-step-nudge', 'done')
    localStorage.removeItem('two-step-nudge:owner')
    const me = {
      email: 'jordan@acme.example',
      name: 'jordan',
      accountsUrl: 'https://accounts.example.test/realms/arcforge/account',
      accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' as const }],
    }
    const s = await renderRoute('/agents', { claws, me })
    await expect
      .element(s.getByText('You are an Owner.', { exact: false }))
      .toBeVisible()
    await s.getByRole('button', { name: 'Skip' }).click()
    expect(localStorage.getItem('two-step-nudge:owner')).toBe('done')
    localStorage.removeItem('two-step-nudge')
    localStorage.removeItem('two-step-nudge:owner')
  })

  it('says nothing when this sign-in used a second step', async () => {
    localStorage.removeItem('two-step-nudge:admin')
    const me = {
      email: 'jordan@acme.example',
      name: 'jordan',
      accountsUrl: 'https://accounts.example.test/realms/arcforge/account',
      secondStep: true,
      accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'admin' as const }],
    }
    const s = await renderRoute('/agents', { claws, me })
    await expect.element(s.getByRole('heading').first()).toBeVisible()
    expect(s.getByRole('button', { name: 'Skip' }).elements()).toHaveLength(0)
  })

  it('lets only the Owner delete a box, after typing its ID', async () => {
    const post = vi.fn(async (url: string, _init?: RequestInit) =>
      !url.endsWith('/removal')
        ? Response.json([])
        : _init?.method === 'POST'
          ? Response.json({}, { status: 202 })
          : Response.json({ removal: null })
    )
    vi.stubGlobal('fetch', post)
    const box: Claw[] = [{ ...claws[0], name: 'c7k2mq', account: 'c7k2mq' }]
    const owner = {
      uid: 'viewer',
      email: 'jordan@acme.example',
      name: 'jordan',
      accountsUrl: null,
      secondStep: true,
      accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' as const }],
    }
    const s = await renderRoute('/agents', { claws: box, me: owner })
    await s.getByRole('heading', { name: 'Acme assistant' }).first().hover()
    await s.getByRole('button', { name: 'More for Acme assistant' }).click()
    expect(s.getByRole('menuitem', { name: 'Delete' }).elements()).toHaveLength(
      0
    )
    await userEvent.keyboard('{Escape}')
    await s.getByRole('heading', { name: 'Acme assistant' }).first().click()
    await s.getByRole('button', { name: 'Delete box' }).click()
    const button = s.getByRole('button', { name: 'Delete this box' })
    await expect.element(button).toBeDisabled()
    const input = s.getByLabelText('Type c7k2mq to confirm')
    await userEvent.fill(input.element(), 'Acme assistant')
    await expect.element(button).toBeDisabled()
    await userEvent.fill(input.element(), 'c7k2mq')
    await expect.element(button).toBeEnabled()
    await button.click()
    expect(post).toHaveBeenCalledWith(
      '/api/high/claws/c7k2mq/removal',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ confirm: 'c7k2mq' }),
      })
    )
  })

  it('lets the Owner grow a box to a bigger size on sale', async () => {
    const post = vi.fn(async (url: string, init?: RequestInit) =>
      url.endsWith('/removal')
        ? Response.json({ removal: null })
        : !url.endsWith('/resize')
          ? Response.json([])
          : init?.method === 'POST'
            ? Response.json({}, { status: 202 })
            : Response.json({
                sku: 'team',
                sizes: [
                  {
                    sku: 'team-plus',
                    label: 'Team Plus',
                    price_aud_month: 586.36,
                  },
                  {
                    sku: 'team-max',
                    label: 'Team Max',
                    price_aud_month: 680.91,
                  },
                ],
                resize: null,
              })
    )
    vi.stubGlobal('fetch', post)
    const box: Claw[] = [{ ...claws[0], name: 'c7k2mq', account: 'c7k2mq' }]
    const owner = {
      email: 'jordan@acme.example',
      name: 'jordan',
      accountsUrl: null,
      secondStep: true,
      accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' as const }],
    }
    const s = await renderRoute('/agents', { claws: box, me: owner })
    await s.getByRole('heading', { name: 'Acme assistant' }).first().hover()
    await s.getByRole('button', { name: 'More for Acme assistant' }).click()
    await s.getByRole('menuitem', { name: 'Resize' }).click()
    const button = s.getByRole('button', { name: 'Resize this box' })
    await expect.element(button).toBeDisabled()
    await s.getByRole('radio', { name: /Team Max/ }).click()
    await button.click()
    expect(post).toHaveBeenCalledWith(
      '/api/claws/c7k2mq/resize',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ sku: 'team-max' }),
      })
    )
  })

  it.each([
    {
      verb: 'Archive',
      initial: 'available',
      pending: 'archiving',
      fresh: false,
    },
    {
      verb: 'Unarchive',
      initial: 'archived',
      pending: 'unarchiving',
      fresh: false,
    },
    {
      verb: 'Archive',
      initial: 'available',
      pending: 'archiving',
      fresh: true,
    },
  ] as const)(
    'lets the Owner confirm $verb for the named agent (fresh sign-in needed: $fresh)',
    async ({ verb, initial, pending, fresh }) => {
      const box: Claw = {
        ...claws[0],
        name: 'c7k2mq',
        account: 'c7k2mq',
        archive: initial,
      }
      const post = vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          if (fresh) return Response.json({ reason: 'fresh' }, { status: 401 })
          return Response.json({ status: pending }, { status: 202 })
        }
        if (url.endsWith('/removal')) return Response.json({ removal: null })
        if (url.endsWith('/resize'))
          return Response.json({ resize: null, sizes: [] })
        if (url === '/api/me/claws')
          return Response.json({ claws: [{ ...box, archive: pending }] })
        return Response.json([])
      })
      vi.stubGlobal('fetch', post)
      const s = await renderRoute('/agents', {
        claws: [box],
        me: {
          email: 'jordan@acme.example',
          name: 'Jordan',
          accountsUrl: null,
          secondStep: true,
          accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
        },
      })
      if (initial === 'archived') {
        await expect
          .element(s.getByRole('button', { name: 'Archived', exact: true }))
          .toBeVisible()
        await expect
          .element(s.getByRole('link', { name: 'Open Acme assistant' }))
          .not.toBeInTheDocument()
      }
      await s.getByRole('heading', { name: 'Acme assistant' }).first().hover()
      await s.getByRole('button', { name: 'More for Acme assistant' }).click()
      await s.getByRole('menuitem', { name: verb }).click()
      const confirm = s.getByRole('button', { name: `${verb} agent` })
      await expect.element(confirm).toBeDisabled()
      await s.getByLabelText('Type c7k2mq to confirm').fill('c7k2mq')
      await confirm.click()
      expect(post).toHaveBeenCalledWith(
        `/api/high/claws/c7k2mq/${verb.toLowerCase()}`,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ confirm: 'c7k2mq' }),
        })
      )
      if (fresh) {
        await expect
          .element(s.getByRole('link', { name: 'Sign in again to continue' }))
          .toHaveAttribute('href', '/api/high/claws/c7k2mq/archive-ready')
        return
      }
      await expect
        .element(
          s.getByRole('button', {
            name: `${verb.slice(0, -1)}ing`,
            exact: true,
          })
        )
        .toBeVisible()
    }
  )

  it('shows no Delete box to an Admin', async () => {
    const box: Claw[] = [{ ...claws[0], name: 'c7k2mq', account: 'c7k2mq' }]
    const admin = {
      uid: 'viewer',
      email: 'jordan@acme.example',
      name: 'jordan',
      accountsUrl: null,
      secondStep: true,
      accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'admin' as const }],
    }
    const s = await renderRoute('/agents', { claws: box, me: admin })
    await s.getByRole('heading', { name: 'Acme assistant' }).first().hover()
    await s.getByRole('button', { name: 'More for Acme assistant' }).click()
    await expect
      .element(s.getByRole('menuitem', { name: 'View profile' }))
      .not.toBeInTheDocument()
    expect(s.getByRole('menuitem', { name: 'Delete' }).elements()).toHaveLength(
      0
    )
    await userEvent.keyboard('{Escape}')
    await s.getByRole('heading', { name: 'Acme assistant' }).first().click()
    await expect
      .element(s.getByRole('button', { name: 'Support', exact: true }))
      .not.toBeInTheDocument()
    expect(
      s.getByRole('button', { name: 'Delete box' }).elements()
    ).toHaveLength(0)
  })
})

it('keeps the Agents list free of duplicate planned navigation actions', async () => {
  vi.stubGlobal('fetch', async (path: string) =>
    Response.json(path.endsWith('/removal') ? { removal: null } : [])
  )
  const s = await renderRoute('/agents', {
    claws: [{ ...claws[0], account: 'c7k2mq' }],
    me: {
      email: 'owner@example.test',
      accounts: [{ id: 'c7k2mq', name: 'Studio', role: 'owner' }],
    },
  })
  await expect.element(s.getByRole('heading', { name: 'Agents' })).toBeVisible()
  for (const name of ['Systems', 'Customize an agent']) {
    expect(
      s.getByRole('button', { name, exact: true }).elements()
    ).toHaveLength(0)
  }
  vi.unstubAllGlobals()
})
