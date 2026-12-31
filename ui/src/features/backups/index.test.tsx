import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import type { ClawBackups } from '@/lib/console-api'

const now = Date.now()
const backups: ClawBackups[] = [
  {
    claw: 'acme',
    label: 'Acme assistant',
    state: 'on',
    every: '6 h',
    keeps: '30 days',
    importAvailable: true,
    points: [0, 1, 2].map((i) => ({
      id: `p${i}`,
      at: new Date(now - (2 + 6 * i) * 3600_000).toISOString(),
      kind: 'scheduled' as const,
    })),
  },
  {
    claw: 'ops',
    label: 'Acme ops',
    state: 'off',
    importAvailable: true,
    every: '6 h',
    keeps: '30 days',
    points: [],
  },
]

// The Worker: a write records the ask (202), a read answers the list.
type Sent = { url: string; method: string; body: unknown }
function worker(list: ClawBackups[] = backups) {
  const sent: Sent[] = []
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    if (String(input) === '/api/me/claws') return Response.json({ claws: [] })
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (method !== 'GET') sent.push({ url: String(input), method, body })
    const data =
      method === 'GET'
        ? list
        : { request: crypto.randomUUID(), state: 'queued' }
    return new Response(JSON.stringify(data), {
      status: method === 'GET' ? 200 : 202,
      headers: { 'content-type': 'application/json' },
    })
  })
  return sent
}
afterEach(() => {
  vi.restoreAllMocks()
})

describe('Agent tools', () => {
  it('shows the newest backup first and asks for no key', async () => {
    const s = await renderRoute('/agents?backup=acme', { backups })
    await expect.element(s.getByText('Acme assistant')).toBeVisible()
    await expect.element(s.getByText('2 h ago')).toBeVisible()
    await expect.element(s.getByText('Older backups (2)')).toBeVisible()
    await expect
      .element(s.getByText(/Existing schedules may still run/).first())
      .toBeVisible()
    expect(document.body.textContent).not.toMatch(/passphrase|secret/i)
  })

  it('shows one agent only when the agent card links here', async () => {
    const s = await renderRoute('/backups?agent=ops', { backups })
    await expect.element(s.getByText('Acme ops')).toBeVisible()
    await expect.element(s.getByText('Acme assistant')).not.toBeInTheDocument()
    expect(s.router.state.location.pathname).toBe('/agents')
    await expect
      .element(s.getByRole('link', { name: 'Back to agents' }))
      .toBeVisible()
  })

  it('keeps schedules off and saved points visible', async () => {
    const sent = worker()
    const s = await renderRoute('/agents?backup=ops', { backups })
    await expect.element(s.getByText('Turned off')).toBeVisible()
    expect(document.body.textContent).not.toContain('Turn on backups')
    expect(sent).toEqual([])
  })

  it('copies the selected backup time without offering unsupported deletion', async () => {
    const sent = worker()
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const s = await renderRoute('/agents?backup=acme', { backups })
    await s.getByText('Older backups (2)').click()
    await s
      .getByRole('button', { name: /Copy backup time/ })
      .last()
      .click()
    expect(copy).toHaveBeenCalledWith(backups[0].points[2].at)
    await s.getByRole('button', { name: 'More for Acme assistant' }).click()
    await expect.element(s.getByText('Turn off backups')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/Delete all backups/)
    expect(sent).toEqual([])
  })

  it('shows the exact time when the clipboard is blocked', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error())
    const s = await renderRoute('/agents?backup=acme', { backups })
    await s
      .getByRole('button', { name: /Copy backup time/ })
      .first()
      .click()
    await expect
      .element(
        s.getByText(
          `Copy this backup time for support: ${backups[0].points[0].at}`
        )
      )
      .toBeVisible()
  })

  it('offers no restore button: support restores in V0', async () => {
    const s = await renderRoute('/agents?backup=acme', { backups })
    await expect
      .element(s.getByText(/To restore a backup, send its date and time/))
      .toBeVisible()
    expect(document.querySelector('[aria-label^="Restore "]')).toBeNull()
  })

  it('holds the buttons while a job runs on the claw', async () => {
    const busy = [{ ...backups[0], job: { kind: 'now', state: 'running' } }]
    const s = await renderRoute('/agents?backup=acme', { backups: busy })
    await expect.element(s.getByText('Backup running.')).toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Back up now' }))
      .not.toBeInTheDocument()
  })

  it('exports, then shows a one-day download link', async () => {
    const sent = worker()
    const s = await renderRoute('/agents?backup=acme', { backups })
    await s.getByRole('button', { name: 'Export' }).first().click()
    await expect.poll(() => sent[0]?.url).toBe('/api/claws/acme/export')
    const ready = [
      {
        ...backups[0],
        export: { id: 'r1', state: 'done', at: new Date().toISOString() },
      },
    ]
    const t = await renderRoute('/agents?backup=acme', { backups: ready })
    await expect
      .element(t.getByRole('link', { name: 'Download' }))
      .toHaveAttribute('href', '/api/claws/acme/export/r1')
  })

  it('imports a stock backup file in parts, with the steps for the agent', async () => {
    const sent: { url: string; method: string; type: string | null }[] = []
    vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === '/api/me/claws') return Response.json({ claws: [] })
      const url = String(input)
      const method = init?.method ?? 'GET'
      const type = new Headers(init?.headers).get('content-type')
      if (method !== 'GET') sent.push({ url, method, type })
      const data =
        method === 'GET'
          ? backups
          : url.endsWith('/import')
            ? { request: 'q1', upload: 'u1', part_bytes: 4 }
            : method === 'PUT'
              ? { part: 1, etag: `e${sent.length}` }
              : { request: 'q1', state: 'queued' }
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const s = await renderRoute('/agents?tool=import', { backups })
    await expect
      .element(s.getByRole('button', { name: 'Import', exact: true }))
      .not.toBeInTheDocument()
    await s.getByLabelText('Target agent').selectOptions('acme')
    await s.getByRole('button', { name: 'Import', exact: true }).click()
    await expect
      .element(s.getByText(/openclaw backup create --verify --output/))
      .toBeVisible()
    const replace = s.getByRole('button', { name: 'Replace the agent' })
    await expect.element(replace).toBeDisabled()
    const file = new File(['0123456789'], 'agent.tar.gz', {
      type: 'application/gzip',
    })
    await userEvent.upload(s.getByLabelText('2. Choose the .tar.gz file'), file)
    await replace.click()
    await expect.poll(() => sent.length).toBe(5)
    expect(sent.map((x) => [x.method, x.url.split('?')[0], x.type])).toEqual([
      ['POST', '/api/claws/acme/import', 'application/json'],
      ['PUT', '/api/claws/acme/import/q1/1', 'application/octet-stream'],
      ['PUT', '/api/claws/acme/import/q1/2', 'application/octet-stream'],
      ['PUT', '/api/claws/acme/import/q1/3', 'application/octet-stream'],
      ['POST', '/api/claws/acme/import/q1/done', 'application/json'],
    ])
  })

  it('shows no upload controls when archive storage is unavailable', async () => {
    const s = await renderRoute('/agents?tool=import', {
      backups: [{ ...backups[0], importAvailable: false }],
    })
    await expect
      .element(s.getByText(/None of your agents can import backups/))
      .toBeVisible()
    await expect
      .element(s.getByLabelText('Target agent'))
      .not.toBeInTheDocument()
  })

  it('shows the import report: names only, and the reason when it failed', async () => {
    const at = new Date().toISOString()
    const done = [
      {
        ...backups[0],
        import: {
          id: 'q1',
          state: 'done' as const,
          at,
          report: {
            result: 'ok' as const,
            imported: 'main',
            plugins: ['voice-call'],
            channels: ['telegram'],
          },
        },
      },
    ]
    const s = await renderRoute('/agents?tool=import', { backups: done })
    await s.getByLabelText('Target agent').selectOptions('acme')
    await expect.element(s.getByText('Agent: main')).toBeVisible()
    await expect
      .element(s.getByText('Plugins to install again: voice-call'))
      .toBeVisible()
    await s.unmount()
    const failed = [
      {
        ...backups[0],
        import: {
          id: 'q2',
          state: 'failed' as const,
          at,
          report: {
            result: 'failed' as const,
            reason: 'the archive has 2 agents; an import brings exactly 1',
          },
        },
      },
    ]
    const t = await renderRoute('/agents?tool=import', { backups: failed })
    await t.getByLabelText('Target agent').selectOptions('acme')
    await expect
      .element(t.getByText(/Import failed. Your claw runs as it was before./))
      .toBeVisible()
    await expect.element(t.getByText(/2 agents/)).toBeVisible()
  })
})
