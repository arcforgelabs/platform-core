import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'

const account = {
  profile: { email: 'eve@example.test', firstName: 'Eve', lastName: 'Fox' },
  methods: [],
  sessions: [],
  linked: [],
}
const me = (role: 'owner' | 'admin' | 'member') => ({
  email: 'eve@example.test',
  name: 'Eve Fox',
  accountsUrl: null,
  accounts: [{ id: 'c7k2mq', name: 'Eve Fox', role }],
})

describe('General settings', () => {
  it('keeps working controls and hides billing options for a member', async () => {
    const screen = await renderRoute('/settings/notifications', {
      me: { ...me('member'), uid: 'viewer' },
      'me-account': account,
    })
    await expect
      .element(screen.getByText('Notification preferences are unavailable.'))
      .toBeVisible()
    await expect
      .element(screen.getByText(/Agent ready/))
      .not.toBeInTheDocument()
    expect(screen.getByText(/Billing/).elements()).toHaveLength(0)
  })

  afterEach(() => vi.unstubAllGlobals())

  it('shows the organisation apart from the person, and an Owner renames it', async () => {
    const put = vi.fn(async () =>
      Response.json({ id: 'c7k2mq', name: 'Acme Builders' })
    )
    vi.stubGlobal('fetch', put)
    const s = await renderRoute('/settings/general', {
      'me-account': account,
      me: me('owner'),
    })
    await expect
      .element(s.getByRole('heading', { name: 'Organisation' }))
      .toBeVisible()
    await expect
      .element(s.getByText('Preferences', { exact: true }))
      .toBeVisible()
    await s.getByRole('button', { name: 'Rename' }).click()
    await s.getByLabelText('Organisation name').fill('Acme Builders')
    await s.getByRole('button', { name: 'Save' }).click()
    await expect.element(s.getByText('Organisation ID c7k2mq')).toBeVisible()
    expect(put).toHaveBeenCalledWith(
      '/api/accounts/c7k2mq/name',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          name: 'Acme Builders',
          expectedName: 'Eve Fox',
        }),
      })
    )
  })

  it('keeps organisation roles and rename permissions separate', async () => {
    const s = await renderRoute('/settings/general', {
      'me-account': account,
      me: {
        ...me('member'),
        accounts: [
          ...me('member').accounts,
          { id: 'c7k2mn', name: 'Another team', role: 'admin' },
        ],
      },
    })
    await expect.element(s.getByText('Organisation ID c7k2mq')).toBeVisible()
    expect(s.getByText('Organisation ID c7k2mn').elements()).toHaveLength(0)
    expect(s.getByRole('button', { name: 'Rename' }).elements()).toHaveLength(0)
    await s.getByRole('button', { name: 'Open navigation' }).click()
    await s.getByRole('button', { name: 'Eve Fox', exact: true }).click()
    await s.getByRole('menuitem', { name: 'Another team' }).click()
    await expect.element(s.getByText('Organisation ID c7k2mn')).toBeVisible()
    expect(s.getByText('Organisation ID c7k2mq').elements()).toHaveLength(0)
    await expect.element(s.getByText('admin', { exact: true })).toBeVisible()
    await expect
      .element(s.getByRole('combobox', { name: 'Theme' }))
      .toBeVisible()
    await s.getByRole('button', { name: 'Rename' }).click()
    await expect
      .element(s.getByLabelText('Organisation name'))
      .toHaveValue('Another team')
  })

  it('shows a User the name with no Rename', async () => {
    const s = await renderRoute('/settings/general', {
      'me-account': account,
      me: me('member'),
    })
    await expect
      .element(s.getByRole('heading', { name: 'Organisation' }))
      .toBeVisible()
    expect(s.getByRole('button', { name: 'Rename' }).elements()).toHaveLength(0)
  })
})
