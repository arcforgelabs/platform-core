import '@/styles/index.css'
import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { DesktopAccess } from './desktop-access'

vi.mock('@/lib/console-preview', () => ({ consolePreview: true }))

it('shows a local desktop and clears controls after disconnecting or switching devices', async () => {
  const view = await render(
    <DesktopAccess computerId='studio' label='Studio' />
  )
  const button = (name: string) => view.getByRole('button', { name })
  const image = view.getByRole('img', { name: 'Studio desktop preview' })
  await expect.element(image).toBeVisible()
  await expect
    .poll(() => (image.element() as HTMLImageElement).naturalWidth)
    .toBe(1600)
  await button('Take control').click()
  await expect
    .element(view.getByRole('status'))
    .toHaveTextContent('Preview only')
  await button('Desktop options').click()
  await view.getByRole('menuitemradio', { name: 'Actual size' }).click()
  await expect.poll(() => image.element().clientWidth).toBe(1600)
  await button('Desktop options').click()
  await view
    .getByRole('menuitemcheckbox', { name: 'Picture in picture' })
    .click()
  await button('Close picture in picture').click()
  await button('Desktop options').click()
  await view.getByRole('menuitem', { name: 'Disconnect' }).click()
  await expect.element(image).not.toBeInTheDocument()
  await button('Reconnect').click()
  await button('Take control').click()
  await view.rerender(<DesktopAccess computerId='desktop' label='Desktop' />)
  await expect
    .element(button('Take control'))
    .toHaveAttribute('aria-pressed', 'false')
  await expect
    .element(view.getByRole('img', { name: 'Desktop desktop preview' }))
    .toBeVisible()
})

it('keeps desktop options available in fullscreen', async ({ skip }) => {
  if (!document.fullscreenEnabled) skip()
  const view = await render(<DesktopAccess computerId='bbc123' label='Scout' />)
  await view.getByRole('button', { name: 'Enter fullscreen' }).click()
  try {
    await expect
      .element(view.getByRole('button', { name: 'Exit fullscreen' }))
      .toBeVisible()
    await view.getByRole('button', { name: 'Desktop options' }).click()
    await view.getByRole('menuitemradio', { name: 'Fit to window' }).click()
    await view.getByRole('button', { name: 'Exit fullscreen' }).click()
    await expect.poll(() => document.fullscreenElement).toBeNull()
  } finally {
    if (document.fullscreenElement) await document.exitFullscreen()
  }
})
