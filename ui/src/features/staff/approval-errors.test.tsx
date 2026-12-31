import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@/styles/index.css'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'
import { WRITE_OUTCOME_UNKNOWN } from '@/lib/api'
import { HIGH_CONNECTION_FAILED } from '@/lib/staff-api'
import { DeleteBox } from '../claws/delete-box'
import { AdoptForm } from './index'

afterEach(() => vi.unstubAllGlobals())

async function capture(state: string) {
  const prefix = import.meta.env.VITE_APPROVAL_CAPTURE_PREFIX
  if (prefix) {
    await page.viewport(333, 720)
    await page.screenshot({ path: prefix + state + '.png' })
  }
}

async function form() {
  const screen = await render(
    <QueryClientProvider client={new QueryClient()}>
      <AdoptForm />
    </QueryClientProvider>
  )
  await userEvent.fill(
    screen.getByRole('textbox', { name: 'Stripe subscription ID' }),
    'sub_fixture'
  )
  await userEvent.fill(
    screen.getByRole('textbox', { name: 'Customer email' }),
    'owner@example.test'
  )
  await userEvent.fill(
    screen.getByRole('textbox', { name: 'Organisation name (the business)' }),
    'Example business'
  )
  await screen.getByRole('button', { name: 'Link and build' }).click()
  await expect.element(screen.getByRole('alert')).toBeVisible()
  return screen
}

describe('protected action error states', () => {
  it('shows a connection fault before any write, not a key prompt', async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetcher)
    const screen = await form()
    await capture('staff-connection')
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent(HIGH_CONNECTION_FAILED)
    expect(
      screen.getByRole('link', { name: 'Confirm with your YubiKey' }).elements()
    ).toHaveLength(0)
    expect(fetcher.mock.calls.every(([, init]) => !init?.method)).toBe(true)
  })

  it('shows an unknown write result and blocks blind form replay', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === '/api/staff/high/session')
        return Response.json({ ready: true })
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetcher)
    const screen = await form()
    await capture('staff-unknown')
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent(WRITE_OUTCOME_UNKNOWN)
    await expect
      .element(screen.getByRole('button', { name: 'Link and build' }))
      .toBeDisabled()
    expect(
      screen.getByRole('link', { name: 'Confirm with your YubiKey' }).elements()
    ).toHaveLength(0)
    expect(
      fetcher.mock.calls.filter(([url]) => url === '/api/staff/high/adoptions')
    ).toHaveLength(1)
  })

  it('opens a safe sign-in check for an opaque redirect without claiming key failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ type: 'opaqueredirect' })
    )
    const screen = await form()
    await expect
      .element(screen.getByRole('link', { name: 'Check protected sign-in' }))
      .toHaveAttribute('href', '/api/staff/high/ready?to=%2Fstaff')
    await capture('staff-auth')
  })

  it('keeps a lost customer delete response unknown, without asking for sign-in', async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetcher)
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <DeleteBox
          open
          onOpenChange={vi.fn()}
          claw={{
            name: 'c7k2mq',
            label: 'Example assistant',
            url: 'https://example.test/',
          }}
        />
      </QueryClientProvider>
    )
    await userEvent.fill(
      screen.getByRole('textbox', { name: 'Type c7k2mq to confirm' }),
      'c7k2mq'
    )
    await screen.getByRole('button', { name: 'Delete this box' }).click()
    await expect.element(screen.getByRole('alert')).toBeVisible()
    await capture('customer-unknown')
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent(WRITE_OUTCOME_UNKNOWN)
    expect(
      screen.getByRole('link', { name: 'Sign in again' }).elements()
    ).toHaveLength(0)
    await expect
      .element(screen.getByRole('button', { name: 'Delete this box' }))
      .toBeDisabled()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
