import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

const account = (id: string, name: string) => ({ id, name, role: 'owner' })
const me = (accounts: unknown[]) => ({
  email: 'jordan@acme.example',
  name: 'jordan',
  accountsUrl: null,
  accounts,
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Create an agent page', () => {
  it('shows no account picker for a person with one account', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json(url.endsWith('/local-gateways') ? [] : { products: [] })
    )
    const s = await renderRoute('/create-agent', {
      claws: [],
      me: me([account('c7k2mq', 'Acme')]),
    })
    await s.getByLabelText('Agent name (optional)').fill('Scout')

    await expect
      .element(s.getByRole('heading', { name: 'Create an agent' }))
      .toBeVisible()
    expect(
      s.getByRole('combobox', { name: 'Account' }).elements()
    ).toHaveLength(0)
    expect(
      s.getByRole('group', { name: 'Gateway hosting' }).elements()
    ).toHaveLength(1)
    const local = s.getByRole('button', { name: 'Local', exact: true })
    await local.click()
    await expect
      .element(s.getByText(/Separate Linux users alone/))
      .toHaveTextContent(/separate network, private storage and connector key/)
    await expect
      .element(s.getByLabelText('Agent name (optional)'))
      .not.toBeVisible()
    await expect
      .element(s.getByLabelText('Agent name', { exact: true }))
      .toHaveValue('Scout')
    await s.getByRole('radio', { name: 'Docker' }).click()
    await expect
      .element(s.getByText(/dedicated persistent volume/))
      .toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Download setup' }))
      .toBeVisible()
    await s.getByRole('button', { name: 'Cloud', exact: true }).click()
    await expect
      .element(s.getByLabelText('Agent name (optional)'))
      .toHaveValue('Scout')
  })

  it('scopes the downloaded setup and confirmation to the chosen account and name', async () => {
    const id = 'd4dcd7ca-3b9a-469b-a280-791ab85e9c3b'
    const path = '/api/accounts/c7k2mq/local-gateways'
    const actualFetch = window.fetch.bind(window)
    const put = vi.fn()
    vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
      if (url === '/arcforge-local-pair.mjs') return actualFetch(url)
      if (url === path && options?.method === 'POST')
        return Response.json({ pairing: id })
      if (options?.method === 'PUT') put(url, JSON.parse(String(options.body)))
      return Response.json(url.endsWith('/orders') ? { products: [] } : [])
    })
    let download = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      download = this.href
    })
    const s = await renderRoute('/create-agent', {
      claws: [],
      me: me([account('c7k2mq', 'Acme')]),
    })
    await s.getByLabelText('Agent name (optional)').fill('Scout')
    await s.getByRole('button', { name: 'Local', exact: true }).click()
    await s.getByRole('button', { name: 'Download setup' }).click()
    const input = s.getByLabelText('Connect with confirmation file')
    await expect.element(input).toBeVisible()
    const script = await (await actualFetch(download)).text()
    expect(script).toContain(JSON.stringify(['c7k2mq', id, 'Scout', 'linux']))
    await input.upload(new File(['{}'], 'wrong.json'))
    await expect
      .element(s.getByRole('alert'))
      .toHaveTextContent('Choose the confirmation file for Scout.')
    expect(put).not.toHaveBeenCalled()
    const proof = {
      version: 1,
      name: 'Scout',
      key: 'a'.repeat(43),
      signature: 'b'.repeat(86),
    }
    await input.upload(
      new File(
        [JSON.stringify({ ...proof, extra: 'unrelated' })],
        'confirmation.json'
      )
    )
    await expect.poll(() => s.router.state.location.pathname).toBe('/agents')
    expect(put).toHaveBeenCalledWith(path + '/' + id, proof)
    expect(s.router.state.location.search).toMatchObject({ account: 'c7k2mq' })
  })

  it('can pair an existing Gateway while the Host directory is unavailable', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/host-orders')
        ? new Promise(() => {})
        : Response.json({ products: [] })
    )
    const s = await renderRoute('/create-agent', {
      claws: [],
      me: { ...me([account('c7k2mq', 'Acme')]), arcForgeHost: true },
    })
    await s.getByRole('button', { name: 'Local', exact: true }).click()
    await expect.element(s.getByText(/Checking your computers/)).toBeVisible()
    await s.getByRole('button', { name: 'Connect an existing Gateway' }).click()
    await expect
      .element(s.getByRole('button', { name: 'Download setup' }))
      .toBeVisible()
  })
  it('keeps the recovered name editable after a pending order expires', async () => {
    const computer = {
      computerId: '6c708600-eaca-4ab7-a5c8-c9154a657b57',
      generation: 1,
      label: 'Office PC',
      offerId: 'team',
    }
    let expired = false
    let quoted = ''
    const quote = {
      orderId: 'o1',
      quoteRevision: 'r',
      amountMinor: 0,
      recurringMinor: 0,
      currency: 'AUD',
      usageTerms: 'Usage only',
      validUntil: 100,
    }
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/host-orders')) return Response.json({ products: [] })
      if (!init?.body)
        return Response.json({
          enabled: true,
          actorId: 'owner',
          grantRevision: 'g',
          source: { kind: 'template', id: 'default', revision: '1' },
          computers: [computer],
          pending: expired
            ? null
            : {
                name: 'Scout',
                quote,
                placement: { kind: 'local', ...computer },
              },
        })
      const input = JSON.parse(String(init.body))
      if (input.action === 'status') {
        expired = true
        return Response.json('expired-unaccepted')
      }
      quoted = input.name
      return Response.json(quote)
    })
    const s = await renderRoute('/create-agent', {
      claws: [],
      me: { ...me([account('c7k2mq', 'Acme')]), arcForgeHost: true },
    })
    await s.getByRole('button', { name: 'Local', exact: true }).click()
    await s.getByRole('button', { name: 'Check order' }).click()
    const field = s.getByRole('textbox', { name: 'Agent name (optional)' })
    await expect.element(field).toBeEnabled()
    await expect.element(field).toHaveValue('Scout')
    await field.fill('Sage')
    await s.getByRole('button', { name: 'Get quote' }).click()
    expect(quoted).toBe('Sage')
  })
  it('confirms a pending Host with the signed-in account and reuses the name card', async () => {
    const id = '604981ac-019c-4e5a-8fe2-b94b69996d90'
    let approved = false
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/host-orders')) return Response.json({ products: [] })
      if (init?.body) {
        expect(JSON.parse(String(init.body))).toEqual({
          action: 'confirm-computer',
          id,
          code: '1234abcd',
        })
        approved = true
        return Response.json({ ok: true })
      }
      return Response.json({
        enabled: true,
        actorId: 'owner',
        grantRevision: '1',
        pending: null,
        source: { kind: 'template', id: 'default', revision: '1' },
        computers: approved
          ? [
              {
                computerId: '6c708600-eaca-4ab7-a5c8-c9154a657b57',
                label: 'Office PC',
                generation: 2,
                offerId: 'team',
              },
            ]
          : [],
        signIns: approved
          ? []
          : [{ id, label: 'Office PC', expiresAt: Date.now() + 300000 }],
      })
    })
    const s = await renderRoute('/create-agent', {
      claws: [],
      me: { ...me([account('c7k2mq', 'Acme')]), arcForgeHost: true },
    })
    await s.getByLabelText('Agent name (optional)').fill('Scout')
    await s.getByRole('button', { name: 'Local', exact: true }).click()
    await s.getByLabelText('Host code for Office PC').fill('1234ABCD')
    expect(approved).toBe(false)
    await s.getByRole('button', { name: 'Connect Office PC' }).click()
    await expect
      .element(s.getByRole('heading', { name: 'Scout' }))
      .toBeVisible()
    expect(approved).toBe(true)
  })
  it('creates on an enrolled computer without a manual pairing step', async () => {
    const computer = {
      computerId: '6c708600-eaca-4ab7-a5c8-c9154a657b57',
      generation: 2,
      label: 'Office PC',
      offerId: 'team',
    }
    const orders: unknown[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/host-orders')) return Response.json({ products: [] })
      if (!init?.body)
        return Response.json({
          enabled: true,
          actorId: 'owner',
          grantRevision: '1',
          computers: [computer],
          source: { kind: 'template', id: 'default', revision: '1' },
          pending: null,
        })
      const input = JSON.parse(String(init.body))
      orders.push(input)
      return Response.json(
        input.action === 'quote'
          ? {
              orderId: 'o1',
              quoteRevision: 'q1',
              currency: 'AUD',
              usageTerms: 'Usage only',
              amountMinor: 0,
              recurringMinor: 0,
              validUntil: Date.now() + 60000,
            }
          : 'accepted'
      )
    })
    const screen = await renderRoute('/create-agent', {
      claws: [],
      me: { ...me([account('c7k2mq', 'Acme')]), arcForgeHost: true },
    })
    await screen.getByLabelText('Agent name (optional)').fill('Scout')
    await screen.getByRole('button', { name: 'Local', exact: true }).click()
    await expect
      .element(screen.getByRole('button', { name: 'Download setup' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('heading', { name: 'Scout' }))
      .toBeVisible()
    await screen
      .getByRole('button', { name: 'Connect an existing Gateway' })
      .click()
    await expect
      .element(screen.getByRole('button', { name: 'Download setup' }))
      .toBeVisible()
    await screen.getByRole('button', { name: 'Create a new Gateway' }).click()
    await screen.getByRole('button', { name: 'Choose a plan' }).click()
    await screen.getByRole('button', { name: 'Get quote' }).click()
    await screen.getByRole('button', { name: 'Accept quote' }).click()
    await expect.element(screen.getByText(/Order accepted/)).toBeVisible()
    expect(orders).toHaveLength(2)
    await screen.getByRole('button', { name: 'View agents' }).click()
    expect(orders).toEqual([
      expect.objectContaining({
        name: 'Scout',
        placement: {
          kind: 'local',
          computerId: computer.computerId,
          generation: 2,
          offerId: 'team',
        },
      }),
      { action: 'accept', orderId: 'o1', revision: 'q1' },
      { action: 'acknowledge', orderId: 'o1', revision: 'q1' },
    ])
  })

  it('uses only the sidebar for multiple accounts', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ products: [] }))
    const s = await renderRoute('/create-agent', {
      claws: [],
      me: me([account('c7k2mq', 'Acme'), account('cz9x90', 'Arc Forge')]),
    })
    await s.getByLabelText('Agent name (optional)').fill('Scout')

    expect(
      s.getByRole('combobox', { name: 'Account' }).elements()
    ).toHaveLength(0)
    await s.getByRole('button', { name: 'Open navigation' }).click()
    await expect
      .element(s.getByRole('button', { name: 'Acme', exact: true }))
      .toBeVisible()
  })

  it('keeps the intended account when opening an old purchase link', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ products: [] }))
    const s = await renderRoute('/accounts/cz9x90/buy', {
      claws: [],
      me: me([account('c7k2mq', 'Acme'), account('cz9x90', 'Arc Forge')]),
    })
    await s.getByRole('button', { name: 'Open navigation' }).click()
    await expect
      .element(s.getByRole('button', { name: 'Arc Forge', exact: true }))
      .toBeVisible()
    expect(s.router.state.location.pathname).toBe('/create-agent')
  })

  it('keeps a sidebar selection on the way from Agents to New agent', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json(url.endsWith('/orders') ? { products: [] } : [])
    )
    const s = await renderRoute('/agents', {
      claws: [],
      me: me([account('c7k2mq', 'Acme'), account('cz9x90', 'Studio')]),
    })
    await s.getByRole('button', { name: 'Open navigation' }).click()
    await s.getByRole('button', { name: 'Acme', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Studio' }).click()
    await s.getByRole('link', { name: 'Create agent' }).click()
    await s.getByLabelText('Agent name (optional)').fill('Test')
    expect(
      page.getByRole('dialog', { name: 'New agent' }).elements()
    ).toHaveLength(0)
    await expect
      .element(s.getByLabelText('Agent name (optional)'))
      .toHaveValue('Test')
    await s.getByRole('button', { name: 'Open navigation' }).click()
    await expect
      .element(s.getByRole('button', { name: 'Studio', exact: true }))
      .toBeVisible()
  })
  it('never substitutes a different account for an inaccessible one', async () => {
    const s = await renderRoute('/accounts/cz9x90/buy', {
      me: me([account('c7k2mq', 'Acme')]),
    })
    await expect
      .element(s.getByText('Only an account owner can create an agent.'))
      .toBeVisible()
    expect(s.getByRole('radio').elements()).toHaveLength(0)
  })
})
