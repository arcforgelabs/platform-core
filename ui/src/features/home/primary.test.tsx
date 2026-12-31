import '@/styles/index.css'
import { renderRoute } from '@/test/render-route'
import { afterEach, expect, it, vi } from 'vitest'
import type { Claw } from '@/lib/api'
import { demoUsage } from '@/lib/demo-data'

const first = 'c7k2mq'
const second = 'c7k2mr'
const user = 'primary-test'
const save = vi.fn(async () => Response.json({ agent: 'luna' }))
const agents = ['Luna', 'Scout', 'Nova'].map((label, i) => ({
  label,
  name: label.toLowerCase(),
  url: 'https://' + label.toLowerCase() + '.example.test/',
  status: i === 1 ? 'online' : 'offline',
}))
function show(
  path: string,
  uid = user,
  account = first,
  rows: Claw[] = agents
) {
  vi.stubGlobal('fetch', save)
  return renderRoute(path, {
    me: {
      uid,
      name: uid,
      email: 'viewer@example.test',
      accounts: [{ id: account, name: 'Test', role: 'member' }],
    },
    claws: rows.map((c) => ({ ...c, account })),
    backups: [],
    usage: demoUsage,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  save.mockClear()
})

it('shows the automatic primary as disabled and only offers a replacement on other agents', async () => {
  const list = await show('/agents')
  await list.getByRole('button', { name: 'More for Scout' }).click()
  await expect
    .element(list.getByRole('menuitem', { name: 'Primary agent' }))
    .toHaveAttribute('aria-disabled', 'true')
  await list.unmount()
  const other = await show('/agents')
  await other.getByRole('button', { name: 'More for Luna' }).click()
  await other.getByRole('menuitem', { name: 'Set as primary' }).click()
  await expect
    .element(other.getByRole('menuitem', { name: 'Set as primary' }))
    .not.toBeInTheDocument()
  await expect
    .element(other.getByRole('img', { name: 'Luna is your primary agent' }))
    .toBeVisible()
  await vi.waitFor(() =>
    expect(document.querySelector('[role=menu]')).toBeNull()
  )
  await vi.waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      '/api/accounts/' + first + '/primary-agent',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ agent: 'luna' }),
      })
    )
  )
  await other.getByRole('button', { name: 'More for Luna' }).click()
  await expect
    .element(other.getByRole('menuitem', { name: 'Primary agent' }))
    .toHaveAttribute('aria-disabled', 'true')
})

it('uses the server selection even offline and skips archived choices', async () => {
  const saved = { ...agents[0], primary: true }
  for (const [rows, name] of [
    [[saved, agents[1]], 'Luna'],
    [[{ ...saved, archive: 'archived' }, agents[1]], 'Scout'],
    [[agents[2]], 'Nova'],
  ] as const) {
    const home = await show('/', user, second, [...rows])
    await expect.element(home.getByRole('heading', { name })).toBeVisible()
    await home.unmount()
  }
})
