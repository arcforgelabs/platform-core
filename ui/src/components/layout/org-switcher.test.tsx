import { renderRoute } from '@/test/render-route'
import { describe, expect, it } from 'vitest'
import { demoBilling } from '@/lib/demo-data'

describe('Organisation menu', () => {
  it('lists only existing memberships', async () => {
    const s = await renderRoute('/billing', {
      billing: demoBilling,
      me: {
        email: 'jordan@acme.example',
        name: 'jordan',
        accountsUrl: null,
        accounts: [
          { id: 'c7k2mq', name: 'Acme', role: 'owner' },
          { id: 'c9zzzz', name: 'Other Co', role: 'admin' },
        ],
      },
    })
    await s.getByRole('button', { name: 'Open navigation' }).click()
    await s.getByRole('button', { name: 'Acme' }).click()
    await expect
      .element(s.getByRole('menuitem', { name: /Acme/ }))
      .toBeVisible()
    await expect
      .element(s.getByRole('menuitem', { name: /Add organisation/ }))
      .not.toBeInTheDocument()
    await s.getByRole('menuitem', { name: 'Other Co' }).click()
    await expect
      .element(
        s.getByText('Organisation billing is unavailable for this account.')
      )
      .toBeVisible()
  })
})
