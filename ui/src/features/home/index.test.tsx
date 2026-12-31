import '@/styles/index.css'
import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { demoUsage } from '@/lib/demo-data'

const agent = {
  name: 'acme',
  label: 'Acme assistant',
  url: 'https://acme.example.test/',
  status: 'online',
}

describe('Home agent card', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('waits for the agent list before showing the customer’s agent', async () => {
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      finish = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/me/claws' ? pending : Response.json({})
      )
    )

    const screen = await renderRoute('/', { usage: demoUsage })
    await expect
      .element(screen.getByRole('heading', { name: 'Loading agents' }))
      .toBeVisible()
    await expect
      .element(screen.getByText('No agent yet'))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('link', { name: 'Create agent' }))
      .not.toBeInTheDocument()

    finish(Response.json({ claws: [agent] }))
    await expect
      .element(screen.getByRole('heading', { name: 'Acme assistant' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: 'Open Agent' }))
      .toHaveAttribute('href', 'https://acme.example.test/')
    await expect
      .element(screen.getByRole('heading', { name: 'Loading agents' }))
      .not.toBeInTheDocument()
  })

  it('finds an unpinned local agent and opens its connection details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url.endsWith('/c7k2mq/local-gateways')
            ? [{ id: 'g1', name: 'Harbor', paired_at: 1 }]
            : []
        )
      )
    )
    const screen = await renderRoute('/', {
      usage: demoUsage,
      claws: [],
      me: {
        uid: 'viewer',
        email: 'jordan@acme.example',
        name: 'Jordan',
        accountsUrl: null,
        accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
      },
    })
    await expect
      .element(screen.getByRole('heading', { name: 'Harbor' }))
      .toBeVisible()
    await expect
      .element(screen.getByText('No agent yet'))
      .not.toBeInTheDocument()
    await screen.getByRole('link', { name: 'Agent details' }).click()
    await expect
      .element(screen.getByRole('heading', { name: 'Connection setup' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: 'Get connection help' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: 'Open agent' }))
      .not.toBeInTheDocument()
  })

  it('connects through the account and only opens a ready agent', async () => {
    const path = '/api/accounts/c7k2mq/local-gateways'
    let connected = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, options?: RequestInit) => {
        if (url === path + '/g1/remote' && options?.method === 'PUT') {
          connected =
            options.body === JSON.stringify({ enabled: true, revision: 3 })
          return Response.json({})
        }
        return Response.json(
          url === path
            ? [
                {
                  id: 'g1',
                  name: 'Harbor',
                  paired_at: 1,
                  remote: {
                    status: connected ? 'ready' : 'disabled',
                    enabled: connected,
                    canManage: true,
                    canOpen: connected,
                    readyForMs: connected ? 30000 : 0,
                    revision: connected ? 4 : 3,
                    lastSeen: null,
                  },
                },
              ]
            : []
        )
      })
    )
    const screen = await renderRoute('/', {
      usage: demoUsage,
      claws: [],
      me: {
        uid: 'viewer',
        email: 'jordan@acme.example',
        name: 'Jordan',
        accountsUrl: null,
        accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
      },
    })
    await screen.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect
      .element(screen.getByRole('link', { name: 'Open Agent' }))
      .toHaveAttribute('href', path + '/g1/open')
    expect(connected).toBe(true)
  })

  it('shows an empty card only after a successful empty response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(url === '/api/me/claws' ? { claws: [] } : {})
      )
    )
    const screen = await renderRoute('/', { usage: demoUsage })
    await expect
      .element(screen.getByRole('heading', { name: 'No agent yet' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: 'Create agent' }))
      .toHaveAttribute('href', '/create-agent')
  })

  it('announces a failure and keeps the retry button focused if retry fails', async () => {
    let respond = () => Promise.resolve(new Response(null, { status: 503 }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url !== '/api/me/claws') return Response.json({})
        return respond()
      })
    )
    const screen = await renderRoute('/', { usage: demoUsage })
    await expect
      .element(screen.getByRole('heading', { name: 'Couldn’t load agents' }))
      .toBeVisible()
    await expect
      .element(screen.getByText('No agent yet'))
      .not.toBeInTheDocument()
    await expect
      .element(
        screen
          .getByRole('status')
          .filter({ hasText: 'Couldn’t load agents. Try again.' })
      )
      .toBeInTheDocument()

    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      finish = resolve
    })
    respond = () => pending
    await screen.getByRole('button', { name: 'Try again' }).click()
    await expect
      .element(screen.getByRole('button', { name: 'Retrying' }))
      .toHaveFocus()
    finish(new Response(null, { status: 503 }))
    await expect
      .element(screen.getByRole('button', { name: 'Try again' }))
      .toHaveFocus()

    respond = () => Promise.resolve(Response.json({ claws: [] }))
    await screen.getByRole('button', { name: 'Try again' }).click()
    await expect
      .element(screen.getByRole('heading', { name: 'No agent yet' }))
      .toBeVisible()
  })

  it('keeps the last loaded agent when a background refresh fails', async () => {
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      finish = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/me/claws' ? pending : Response.json({})
      )
    )
    const screen = await renderRoute('/', { usage: demoUsage, claws: [agent] })
    const refresh = screen.router.options.context.queryClient.invalidateQueries(
      { queryKey: ['claws'] }
    )
    await expect
      .element(screen.getByRole('link', { name: 'Open Agent' }))
      .toBeVisible()
    finish(new Response(null, { status: 503 }))
    await refresh
    await expect
      .element(screen.getByRole('link', { name: 'Open Agent' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('heading', { name: 'Couldn’t load agents' }))
      .not.toBeInTheDocument()
  })
})
