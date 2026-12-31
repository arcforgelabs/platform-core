import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'

afterEach(() => vi.unstubAllGlobals())
const target = '33333333-3333-4333-8333-333333333333'
const base = '/api/accounts/c7k2mq'
function directory(
  role = 'owner',
  status = 200,
  blocked = false,
  staffRoster = false,
  versionedGrants = false,
  assigned = false,
  admin = false,
  localStaging = false
) {
  const seen: string[] = []
  const account = { id: 'c7k2mq', name: 'Acme', role }
  const members = [
    { uid: 'me', name: 'Kim', role },
    { uid: 'owner', name: 'Uma', role: 'owner' },
    { uid: 'admin', name: 'Jo', role: 'admin' },
    {
      uid: target,
      name: 'Lee',
      role: admin ? 'admin' : 'member',
      email: 'lee@acme.example',
      boxes: [],
    },
  ]
  const boxes = [
    {
      id: 'b7k2mq',
      label: 'Sales',
      users: staffRoster
        ? [{ uid: 'admin', level: 'operate' }]
        : assigned
          ? [{ uid: target, level: admin ? 'administer' : 'operate' }]
          : [],
      blocked: blocked ? [target] : [],
    },
  ]
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/me/claws') return Response.json({ claws: [] })
    if (init?.method) {
      seen.push([init.method, path, init.body].join(' '))
      if (versionedGrants)
        return Response.json(
          { grantRevision: 'g2', revocationPending: false },
          { status }
        )
      return Response.json(
        { applied: false },
        { status: localStaging && path.endsWith('/role') ? 200 : status }
      )
    }
    seen.push(path)
    if (path === '/api/me')
      return Response.json({ uid: 'me', accounts: [account], localStaging })
    if (path === base + '/team')
      return Response.json({
        role,
        members,
        boxes,
        staffRoster,
        versionedGrants,
      })
    if (versionedGrants && path === base + '/members/' + target + '/access')
      return Response.json({
        expectedRevision: 'g1',
        assignment: { mode: 'all', defaultLevel: 'viewer' },
        allowed: ['viewer'],
        computers: [
          { id: 'b7k2mq', label: 'Sales', agents: ['Main', 'Writer'] },
        ],
      })
    if (path === base + '/boxes') return Response.json({ boxes })
    return Response.json({}, { status: 404 })
  })
  return seen
}
describe('Computer access', () => {
  it.each(['Operator', 'None'])(
    'saves Member before applying %s to a former admin',
    async (choice) => {
      const seen = directory('owner', 200, false, false, false, true, true)
      const s = await renderRoute('/team', {})
      await s.getByRole('button', { name: 'Manage access for Lee' }).click()
      const panel = s.getByRole('complementary', { name: 'Manage permissions' })
      await panel.getByRole('button', { name: 'Member', exact: true }).click()
      await panel.getByRole('combobox', { name: 'Sales access' }).click()
      await s.getByRole('option', { name: choice }).click()
      await panel.getByRole('button', { name: 'Save changes' }).click()
      await expect
        .poll(() => seen.filter((x) => x.startsWith('PUT')))
        .toEqual([
          'PUT ' + base + '/members/' + target + '/role {"role":"member"}',
          choice === 'None'
            ? 'PUT ' + base + '/boxes/b7k2mq/blocked/' + target + ' {}'
            : 'PUT ' +
              base +
              '/boxes/b7k2mq/users/' +
              target +
              ' {"level":"operate"}',
        ])
    }
  )
  it('uses the profile without a layout switcher and reports a partial save', async () => {
    directory('owner', 403, false, false, false, true, true, true)
    const s = await renderRoute('/team', {
      me: {
        uid: 'me',
        localStaging: true,
        email: 'me@example.test',
        accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
      },
    })
    await s.getByRole('button', { name: 'Manage access for Lee' }).click()
    const panel = s.getByRole('complementary', { name: 'Manage permissions' })
    await panel.getByRole('button', { name: 'Member', exact: true }).click()
    const operator = panel.getByRole('button', {
      name: 'Operator',
      exact: true,
    })
    await operator.click()
    await expect
      .element(panel.getByRole('group', { name: 'Permission layout' }))
      .not.toBeInTheDocument()
    await expect.element(operator).toHaveAttribute('aria-pressed', 'true')
    ;(
      panel
        .getByRole('button', { name: 'Save changes' })
        .element() as HTMLButtonElement
    ).focus()
    await userEvent.keyboard('{Enter}')
    await expect
      .element(panel.getByRole('alert'))
      .toHaveTextContent('Member role saved.')
  })
  it('opens the permissions card and removes inherited access with None', async () => {
    const seen = directory('owner', 200, false, false, false, true)
    const s = await renderRoute('/team', {})
    await s.getByRole('button', { name: /Agent permissions for Lee/ }).click()
    const panel = s.getByRole('complementary', { name: 'Manage permissions' })
    await expect.element(s.getByRole('dialog')).not.toBeInTheDocument()
    await expect
      .element(panel.getByRole('button', { name: 'Member', exact: true }))
      .toHaveAttribute('aria-pressed', 'true')
    await expect
      .element(panel.getByRole('button', { name: 'Member actions' }))
      .toBeVisible()
    const role = panel.getByRole('combobox', { name: 'Sales access' })
    await expect.element(role).toHaveTextContent('Operator')
    await role.click()
    expect(
      s
        .getByRole('option')
        .elements()
        .map((el) => el.textContent)
    ).toEqual(['None', 'Operator', 'Admin'])
    await s.getByRole('option', { name: 'None' }).click()
    await panel.getByRole('button', { name: 'Save changes' }).click()
    await expect
      .poll(() => seen.filter((x) => x.startsWith('PUT')))
      .toEqual(['PUT ' + base + '/boxes/b7k2mq/blocked/' + target + ' {}'])
    await expect.element(panel).not.toBeInTheDocument()
  })
  it('saves a revision-bound empty assignment for both siblings without writing legacy grants', async () => {
    const seen = directory('owner', 200, false, false, true)
    const s = await renderRoute('/team', {})
    await userEvent.click(
      s.getByRole('button', { name: 'Manage access for Lee' })
    )
    await userEvent.click(s.getByRole('button', { name: 'Restricted' }))
    await expect.element(s.getByText('Main · Writer')).toBeVisible()
    const select = s.getByRole('combobox', { name: 'Sales access' })
    await expect.element(select).toHaveValue('viewer')
    await select.selectOptions('')
    await userEvent.click(s.getByRole('button', { name: 'Save changes' }))
    await expect
      .poll(() => seen.filter((x) => x.startsWith('PUT')))
      .toEqual([
        'PUT ' +
          base +
          '/members/' +
          target +
          '/access {"assignment":{"mode":"restricted","byComputer":{}},"expectedRevision":"g1"}',
      ])
    expect(seen).not.toContain(base + '/boxes')
  })
  it('keeps staff operator levels visible and leaves membership to the staff roster', async () => {
    directory('owner', 200, false, true)
    const s = await renderRoute('/team', {})
    await userEvent.click(
      s.getByRole('button', { name: 'Manage access for Jo' })
    )
    const panel = s.getByRole('complementary', { name: 'Manage permissions' })
    await expect
      .element(panel.getByRole('combobox'))
      .toHaveTextContent('Operator')
    await expect
      .element(panel.getByRole('button', { name: 'Member actions' }))
      .not.toBeInTheDocument()
    await expect
      .element(s.getByRole('button', { name: 'Add member' }))
      .not.toBeInTheDocument()
  })
  it('refuses an unavailable explicit organisation without reading another roster', async () => {
    const seen = directory()
    const s = await renderRoute('/team?account=c7k2mr', {})
    await expect
      .element(s.getByRole('alert'))
      .toHaveTextContent('organisation is unavailable')
    expect(seen).not.toContain(base + '/team')
  })
  it('allows an admin to assign one member to one computer without editing organisation roles', async () => {
    const seen = directory('admin')
    const s = await renderRoute('/team', {})
    await userEvent.click(
      s.getByRole('button', { name: 'Manage access for Lee' })
    )
    await expect
      .element(s.getByRole('button', { name: 'Admin', exact: true }))
      .toBeDisabled()
    await expect
      .element(s.getByRole('combobox', { name: 'Sales access' }))
      .toHaveTextContent('None')
    await s.getByRole('combobox', { name: 'Sales access' }).click()
    await s.getByRole('option', { name: 'Operator' }).click()
    await userEvent.click(s.getByRole('button', { name: 'Save changes' }))
    await expect
      .poll(() => seen)
      .toContain(
        'PUT ' + base + '/boxes/b7k2mq/users/' + target + ' {"level":"operate"}'
      )
    expect(seen.filter((x) => x.startsWith('PUT'))).toHaveLength(1)
  })
  it('does not grant a role while unblocking and shows a failed save', async () => {
    const seen = directory('owner', 403, true)
    const s = await renderRoute('/team', {})
    await userEvent.click(
      s.getByRole('button', { name: 'Manage access for Lee' })
    )
    await s.getByRole('combobox', { name: 'Sales access' }).click()
    await s.getByRole('option', { name: 'Operator' }).click()
    await userEvent.click(s.getByRole('button', { name: 'Save changes' }))
    await expect
      .element(s.getByRole('alert'))
      .toHaveTextContent('confirm the change')
    expect(seen.filter((x) => /^(DELETE|PUT)/.test(x))).toEqual([
      'DELETE ' + base + '/boxes/b7k2mq/blocked/' + target + ' {}',
    ])
  })
  it('allows an owner to change an organisation role without touching gateway grants', async () => {
    const seen = directory()
    const s = await renderRoute('/team', {})
    await userEvent.click(
      s.getByRole('button', { name: 'Manage access for Lee' })
    )
    await userEvent.click(s.getByRole('button', { name: 'Admin', exact: true }))
    await expect
      .element(s.getByRole('combobox', { name: 'Sales access' }))
      .toBeDisabled()
    await userEvent.click(s.getByRole('button', { name: 'Save changes' }))
    await expect
      .poll(() => seen.filter((x) => x.startsWith('PUT')))
      .toEqual([
        'PUT ' + base + '/members/' + target + '/role {"role":"admin"}',
      ])
  })
  it('requires explicit confirmation before removing a member', async () => {
    const seen = directory()
    const s = await renderRoute('/team', {})
    await userEvent.click(
      s.getByRole('button', { name: 'Manage access for Lee' })
    )
    const openRemoval = async () => {
      await s.getByRole('button', { name: 'Member actions' }).click()
      await s
        .getByRole('menuitem', { name: 'Remove from organisation' })
        .click()
      await expect.element(s.getByRole('alertdialog')).toHaveTextContent('Lee')
    }
    await openRemoval()
    await expect
      .element(s.getByRole('button', { name: 'Cancel' }))
      .toHaveFocus()
    await s.getByRole('button', { name: 'Cancel' }).click()
    await openRemoval()
    expect(seen.some((x) => x.startsWith('DELETE'))).toBe(false)
    await userEvent.click(s.getByRole('button', { name: 'Confirm removal' }))
    await expect
      .poll(() => seen)
      .toContain('DELETE ' + base + '/members/' + target + ' {}')
  })
  it('excludes self, owners and other admins from admin management', async () => {
    directory('admin')
    const s = await renderRoute('/team', {})
    await expect
      .element(s.getByRole('button', { name: 'Manage access for Lee' }))
      .toBeVisible()
    for (const name of ['Uma', 'Kim', 'Jo'])
      await expect
        .element(s.getByRole('button', { name: 'Manage access for ' + name }))
        .not.toBeInTheDocument()
  })
})
