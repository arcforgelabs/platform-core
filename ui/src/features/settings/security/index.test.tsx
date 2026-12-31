import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'

const account = {
  profile: {
    email: 'jordan@acme.example',
    firstName: 'Jordan',
    lastName: 'Lee',
  },
  methods: [
    { id: 'p1', type: 'password', label: '', created: 1 },
    { id: 'k1', type: 'webauthn-passwordless', label: 'Laptop', created: 2 },
    { id: 'o1', type: 'otp', label: '', created: 3 },
  ],
  sessions: [
    {
      id: 's1',
      device: 'Firefox on Linux',
      ip: '203.0.113.7',
      started: 1,
      lastAccess: 2,
      current: true,
    },
    {
      id: 's2',
      device: 'Safari on iOS',
      ip: '198.51.100.4',
      started: 1,
      lastAccess: 2,
      current: false,
    },
  ],
  linked: [
    {
      alias: 'google',
      name: 'Google',
      connected: true,
      username: 'jordan@gmail.example',
    },
    { alias: 'github', name: 'GitHub', connected: false, username: '' },
  ],
}

describe('Security page', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    sessionStorage.clear()
  })

  it('does not go to the sign-in pages again after a trip that came back with no token', async () => {
    // The trip just went and came back with no Keycloak session (
    // 24 Nov 2026: the page reloaded without end, then Settings opened the
    // sign-in page). The page asks with a button instead.
    sessionStorage.setItem('me-account-connect', String(Date.now()))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: 'sign in again', connect: '/api/me/account/connect' },
          { status: 401 }
        )
      )
    )
    const s = await renderRoute('/settings/security?done=sign-in', {})
    await expect
      .element(s.getByText('To see your account settings, confirm it is you.'))
      .toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Confirm it is you' }))
      .toBeVisible()
  })

  it('shows every part of the account in the console, with no Keycloak link', async () => {
    const s = await renderRoute('/settings/security', { 'me-account': account })
    await expect
      .element(s.getByRole('heading', { name: 'Security' }))
      .toBeVisible()
    // Your name is under General now.
    expect(s.getByText('Jordan Lee').elements()).toHaveLength(0)
    await expect
      .element(s.getByRole('link', { name: 'Change password' }))
      .toHaveAttribute('href', '/api/me/account/action?add=password')
    await expect.element(s.getByText('Laptop')).toBeVisible()
    await expect
      .element(s.getByRole('link', { name: 'Add a passkey' }))
      .toHaveAttribute('href', '/api/me/account/action?add=passkey')
    await expect
      .element(s.getByRole('link', { name: 'Set up', exact: true }))
      .toHaveAttribute('href', '/api/me/account/action?add=recovery-codes')
    await expect.element(s.getByText('This device')).not.toBeVisible()
    await s.getByText('Active sessions', { exact: true }).click()
    await expect.element(s.getByText('This device')).toBeVisible()
    await expect
      .element(s.getByRole('button', { name: 'Sign out' }))
      .toBeVisible()
    await s.getByText('Sign-in providers').click()
    await expect
      .element(s.getByRole('button', { name: 'Unlink' }))
      .toBeVisible()
    await expect
      .element(s.getByRole('link', { name: 'Link' }))
      .toHaveAttribute('href', '/api/me/account/action?link=github')
    for (const a of s.container.querySelectorAll('a'))
      expect(a.getAttribute('href') ?? '').not.toContain('/realms/')
  })

  it('removes a method only through the sign-in pages', async () => {
    const s = await renderRoute('/settings/security', { 'me-account': account })
    const removes = s.getByRole('link', { name: 'Remove' }).elements()
    expect(removes.map((r) => r.getAttribute('href'))).toEqual([
      '/api/me/account/action?remove=k1',
      '/api/me/account/action?remove=o1',
    ])
  })

  it('opens Settings on General', async () => {
    const s = await renderRoute('/settings', { 'me-account': account })
    await expect
      .element(s.getByRole('heading', { name: 'General' }))
      .toBeVisible()
  })

  it('shows your name and email under Account', async () => {
    const s = await renderRoute('/settings/account', { 'me-account': account })
    await expect.element(s.getByText('Jordan Lee')).toBeVisible()
    await expect.element(s.getByText('jordan@acme.example')).toBeVisible()
    await expect
      .element(s.getByRole('link', { name: 'Edit name' }))
      .toHaveAttribute('href', '/api/me/account/action?add=name')
  })
})
