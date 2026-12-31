import { renderRoute } from '@/test/render-route'
import { expect, it } from 'vitest'
import { page, userEvent } from 'vitest/browser'

it('reveals status on hover without pinning it on click', async () => {
  await page.viewport(1000, 800)
  const screen = await renderRoute('/settings/agents', { claws: [] })
  const trigger = screen.getByRole('status', { name: /agents online/ })
  const preview = screen.getByRole('tooltip', { name: 'Agent status' })
  await trigger.hover()
  await expect.element(preview).toBeVisible()
  await trigger.click()
  await expect.element(preview).toBeVisible()
  await preview.hover()
  await expect.element(preview).toBeVisible()
  await screen.getByRole('button', { name: 'Expand sidebar' }).hover()
  await expect.element(preview).not.toBeInTheDocument()
  await userEvent.keyboard('{Enter}')
  await expect.element(preview).not.toBeInTheDocument()
})
