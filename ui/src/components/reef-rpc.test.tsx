import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { ReefRpc } from './reef-rpc'

vi.mock('@/lib/diagnostics-target', () => ({ diagnosticsTarget: 'c7k2mq' }))

afterEach(() => vi.unstubAllGlobals())
const screen = (staff = false) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ReefRpc staff={staff} />
    </QueryClientProvider>
  )
it('opens and ends a separate grant without asking for SSH', async () => {
  let version: string | null = null
  let until: number | null = null
  const writes: string[] = []
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    expect(path).toBe('/api/claws/c7k2mq/diagnostics')
    if (options.method) {
      writes.push(options.method)
      expect(JSON.parse(String(options.body))).toEqual({ version })
      version = 'new'
      until = options.method === 'PUT' ? Date.now() + 900000 : null
    }
    return Response.json({ version, until, job: null })
  })
  const s = await screen()
  await s.getByRole('button', { name: 'Allow for 15 minutes' }).click()
  await s.getByRole('button', { name: 'End diagnostics' }).click()
  await expect
    .element(s.getByRole('button', { name: 'Allow for 15 minutes' }))
    .toBeVisible()
  expect(writes).toEqual(['PUT', 'DELETE'])
})
it('requests a fixed check and displays the filtered response', async () => {
  let sent = false
  vi.stubGlobal('fetch', async (path: string, opts: RequestInit) => {
    expect(path).toBe('/api/staff/reef-diagnostics')
    if (opts.method === 'POST') {
      expect(JSON.parse(String(opts.body))).toEqual({ version: 'test' })
      sent = true
    }
    return Response.json({
      version: 'test',
      until: Date.now() + 900000,
      job: sent ? { state: 'connected', checkedAt: Date.now() } : null,
    })
  })
  const s = await screen(true)
  await s.getByRole('button', { name: 'Check channels' }).click()
  await expect
    .element(s.getByRole('status'))
    .toHaveTextContent('Channels connected')
})

it('shows a specific reason without guessing that channels are offline', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      version: 'test',
      until: Date.now() + 900000,
      job: { state: 'none_enabled', checkedAt: Date.now() },
    })
  )
  const s = await screen(true)
  await expect
    .element(s.getByRole('status'))
    .toHaveTextContent('No enabled channels are set up')
})

it('keeps a typed reply separate from granting access and allows early closure', async () => {
  const decline = vi.fn()
  const writes: unknown[] = []
  let until: number | null = null
  vi.stubGlobal('fetch', async (_: string, opts: RequestInit) => {
    if (opts.method) {
      writes.push(JSON.parse(String(opts.body)))
      until = opts.method === 'PUT' ? Date.now() + 900000 : null
    }
    return Response.json({ version: 'v', until, job: null })
  })
  const s = await render(
    <QueryClientProvider client={new QueryClient()}>
      <ReefRpc
        invite={{ id: 4, at: new Date().toISOString(), busy: false, decline }}
      />
    </QueryClientProvider>
  )
  await expect
    .element(s.getByText('Channel diagnostics · c7k2mq'))
    .toBeVisible()
  await s.getByRole('button', { name: 'Decline and reply' }).click()
  expect(decline).toHaveBeenCalledOnce()
  expect(writes).toEqual([])
  await s.getByRole('button', { name: 'Approve for 15 minutes' }).click()
  await s.getByRole('button', { name: 'Revoke access' }).click()
  expect(writes).toEqual([{ version: 'v', chatMessage: 4 }, { version: 'v' }])
})
