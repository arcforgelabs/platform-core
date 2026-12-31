import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { WRITE_OUTCOME_UNKNOWN } from '@/lib/api'
import { DeleteBox } from '../claws/delete-box'
import { AccountCard } from './accounts'

const account = {
  account: { id: 'fixture', name: 'Example business' },
  members: [
    {
      uid: 'person',
      email: 'person@example.test',
      name: 'Person',
      role: 'member',
    },
  ],
  invitations: [{ id: 'invite', email: 'invited@example.test' }],
  boxes: [],
  orders: [],
  activity: [],
}
const claw = {
  name: 'c7k2mq',
  label: 'Example assistant',
  url: 'https://example.test/',
}
const client = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
afterEach(() => vi.unstubAllGlobals())

function DeleteHarness({ mounted = true }: { mounted?: boolean }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button onClick={() => setOpen(true)}>Open delete</button>
      {mounted && <DeleteBox claw={claw} open={open} onOpenChange={setOpen} />}
    </>
  )
}

describe('protected retry lifecycle', () => {
  it.each(['Invite', 'Resend'])(
    'keeps the role lock through pending %s and failed account reads, including remount',
    async (sibling) => {
      const query = client()
      query.setQueryData(['me'], { staffRole: 'admin' })
      query.setQueryData(['staff-account', 'fixture'], account)
      const pending = deferred<Response>()
      const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/staff/high/session')
          return Response.json({ ready: true })
        if (init?.method === 'PUT') throw new TypeError('Failed to fetch')
        if (init?.method === 'POST') return pending.promise
        return Response.json({ error: 'read failed' }, { status: 503 })
      })
      vi.stubGlobal('fetch', fetcher)
      const tree = (mounted: boolean) => (
        <QueryClientProvider client={query}>
          {mounted && <AccountCard id='fixture' />}
        </QueryClientProvider>
      )
      const screen = await render(tree(true))
      const role = screen.getByRole('combobox', {
        name: 'Role of person@example.test',
      })
      await userEvent.selectOptions(role, 'admin')
      await expect.element(role).toBeDisabled()
      if (sibling === 'Invite')
        await userEvent.fill(
          screen.getByRole('textbox', { name: 'Invite a person' }),
          'new@example.test'
        )
      await screen.getByRole('button', { name: sibling, exact: true }).click()
      await expect
        .element(screen.getByRole('button', { name: sibling, exact: true }))
        .toBeDisabled()
      await expect.element(role).toBeDisabled()
      expect(
        fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')
      ).toHaveLength(1)
      // A normal sibling success starts a read, but its failed read cannot clear uncertainty.
      pending.resolve(Response.json({}))
      await vi.waitFor(() =>
        expect(
          fetcher.mock.calls.some(
            ([url, init]) =>
              url === '/api/staff/accounts/fixture' && !init?.method
          )
        ).toBe(true)
      )
      await vi.waitFor(() =>
        expect(query.getQueryState(['staff-account', 'fixture'])?.status).toBe(
          'error'
        )
      )
      await screen.rerender(tree(false))
      await screen.rerender(tree(true))
      // The failed query unmounts Card. A stale cached card still must not unlock.
      await query.cancelQueries({ queryKey: ['staff-account', 'fixture'] })
      query.setQueryData(['staff-account', 'fixture'], account)
      await expect.element(role).toBeDisabled()
      // Restore the account with a real successful query, not a cache write.
      const fresh = deferred<Response>()
      fetcher.mockImplementation(async () => fresh.promise)
      const check = query.refetchQueries({
        queryKey: ['staff-account', 'fixture'],
      })
      fresh.resolve(Response.json(account))
      await check
      await expect.element(role).toBeEnabled()
    }
  )

  it.each(['empty', 'requested'])(
    'keeps delete uncertainty across Escape/reopen and remount until a fresh %s removal read',
    async (state) => {
      const query = client()
      query.setQueryData(['removal', claw.name], null)
      const fetcher = vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
      vi.stubGlobal('fetch', fetcher)
      const tree = (mounted: boolean) => (
        <QueryClientProvider client={query}>
          <DeleteHarness mounted={mounted} />
        </QueryClientProvider>
      )
      const screen = await render(tree(true))
      const input = () =>
        screen.getByRole('textbox', { name: 'Type c7k2mq to confirm' })
      const button = () =>
        screen.getByRole('button', { name: 'Delete this box' })
      await userEvent.fill(input(), claw.name)
      await button().click()
      await expect
        .element(screen.getByRole('alert'))
        .toHaveTextContent(WRITE_OUTCOME_UNKNOWN)
      await userEvent.keyboard('{Escape}')
      await screen.getByRole('button', { name: 'Open delete' }).click()
      await userEvent.fill(input(), claw.name)
      await expect.element(button()).toBeDisabled()
      expect(fetcher).toHaveBeenCalledTimes(1)
      await screen.rerender(tree(false))
      await screen.rerender(tree(true))
      await userEvent.fill(input(), claw.name)
      await expect.element(button()).toBeDisabled()
      expect(fetcher).toHaveBeenCalledTimes(1)
      query.setQueryData(['removal', claw.name], null)
      await expect.element(button()).toBeDisabled()
      // A fresh failed read leaves the cached null in place, and must not unlock.
      await query
        .fetchQuery({
          queryKey: ['removal', claw.name],
          staleTime: 0,
          queryFn: async () => {
            throw new Error('read failed')
          },
        })
        .catch(() => {})
      await expect.element(button()).toBeDisabled()
      const fresh = deferred<null | {
        state: 'requested'
        stage: number
        requested_at: number
      }>()
      const check = query.fetchQuery({
        queryKey: ['removal', claw.name],
        staleTime: 0,
        queryFn: () => fresh.promise,
      })
      await expect.element(button()).toBeDisabled()
      fresh.resolve(
        state === 'empty'
          ? null
          : { state: 'requested', stage: 0, requested_at: 1 }
      )
      await check
      if (state === 'empty') {
        await expect.element(button()).toBeEnabled()
        await expect.element(screen.getByRole('alert')).not.toBeInTheDocument()
      } else await expect.element(button()).toBeDisabled()
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
  )
})
