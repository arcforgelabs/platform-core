import { renderRoute } from '@/test/render-route'
import { beforeEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { THEME_STORAGE_KEY } from '@/lib/theme'

const root = document.documentElement

describe('Appearance', () => {
  beforeEach(() => localStorage.removeItem(THEME_STORAGE_KEY))

  it('keeps the Arc Forge theme and switches light and dark only', async () => {
    localStorage.setItem(
      THEME_STORAGE_KEY,
      JSON.stringify({ theme: 'tide', themeMode: 'dark' })
    )
    const s = await renderRoute('/settings/appearance', {})
    // A theme family saved before 24 Nov 2026 is ignored.
    await expect.poll(() => root.dataset.theme).toBe('openknot')
    await expect
      .element(s.getByRole('button', { name: 'Tide' }))
      .not.toBeInTheDocument()

    await userEvent.click(s.getByRole('radio', { name: 'Light' }))

    await expect.poll(() => root.dataset.theme).toBe('openknot-light')
    expect(root.dataset.themeMode).toBe('light')
    expect(JSON.parse(localStorage.getItem(THEME_STORAGE_KEY) ?? '{}')).toEqual(
      { theme: 'knot', themeMode: 'light' }
    )
  })

  it('retains support access without a picture chooser', async () => {
    const s = await renderRoute('/settings/agents', { backups: [] })
    await expect
      .element(s.getByText('Support access', { exact: true }))
      .toBeVisible()
    expect(s.getByRole('radio').elements()).toHaveLength(0)
    await expect.element(s.getByText('Agent pictures')).not.toBeInTheDocument()
  })
})
