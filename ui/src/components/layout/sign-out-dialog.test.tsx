import { renderRoute } from '@/test/render-route'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { demoBilling } from '@/lib/demo-data'
import { SignOutDialog } from './sign-out-dialog'

describe('Log out', () => {
  it('asks on the console first, and Cancel keeps the person signed in', async () => {
    const s = await renderRoute('/billing', { billing: demoBilling })
    await s.getByRole('button', { name: 'Open navigation' }).click()
    await s.getByRole('link', { name: 'Settings' }).first().click()
    await s
      .getByRole('button', { name: /Log out/ })
      .first()
      .click()
    const dialog = s.getByRole('dialog', { name: 'Log out?' })
    await expect.element(dialog).toBeVisible()
    await expect.element(dialog.getByText('jordan@acme.example')).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect.element(dialog).not.toBeInTheDocument()
  })

  it('has a close button for a click by mistake', async () => {
    const onOpenChange = vi.fn()
    const s = await render(
      <SignOutDialog open onOpenChange={onOpenChange} who='a@b.example' />
    )
    await s.getByRole('button', { name: 'Close' }).click()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('goes to the Worker sign-out on Log out', async () => {
    const go = vi.fn()
    const s = await render(
      <SignOutDialog open onOpenChange={() => {}} who='a@b.example' go={go} />
    )
    await s.getByRole('button', { name: 'Log out' }).click()
    expect(go).toHaveBeenCalledWith('/auth/sign-out')
    await expect
      .element(s.getByRole('button', { name: 'Logging out…' }))
      .toBeDisabled()
  })
})
