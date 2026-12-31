import '@/styles/index.css'
import { renderRoute } from '@/test/render-route'
import { expect, it } from 'vitest'
import { page, userEvent } from 'vitest/browser'

it('moves the workspace once for a desktop preview without navigating', async () => {
  await page.viewport(1132, 979)
  const screen = await renderRoute('/settings/agents', { claws: [] })
  const previous = localStorage.getItem('section-panel')
  try {
    const hide = screen.getByRole('button', { name: 'Hide Settings' })
    if (previous !== 'closed') await hide.click()
    const main = screen.getByRole('main')
    const workspace = main.element().closest('[data-slot="sidebar-inset"]')!
    const radius = () => getComputedStyle(workspace).borderStartStartRadius
    const closedRadius = radius()
    expect(closedRadius).not.toBe('0px')
    const start = main.element().getBoundingClientRect().left
    await screen.getByRole('link', { name: 'People', exact: true }).hover()
    await expect
      .element(screen.getByRole('button', { name: 'Pin People' }))
      .toBeVisible()
    expect(main.element().getBoundingClientRect().left - start).toBe(258)
    const panel = document.getElementById('section-panel')!
    expect(panel.getBoundingClientRect().right).toBe(
      workspace.getBoundingClientRect().left
    )
    expect(getComputedStyle(panel).backgroundColor).not.toBe(
      getComputedStyle(workspace).backgroundColor
    )
    expect(panel.querySelector('[role=separator]')).toBeNull()
    expect(radius()).toBe('0px')
    expect(getComputedStyle(workspace).borderEndStartRadius).toBe('0px')
    expect(screen.router.state.location.pathname).toBe('/settings/agents')
    await userEvent.keyboard('{Escape}')
    await expect
      .poll(() => main.element().getBoundingClientRect().left)
      .toBe(start)
    expect(radius()).toBe(closedRadius)
  } finally {
    if (previous === null) localStorage.removeItem('section-panel')
    else localStorage.setItem('section-panel', previous)
  }
})

it('opens the tablet rail and panel in a single inset drawer', async () => {
  await page.viewport(826, 979)
  const screen = await renderRoute('/settings/agents', { claws: [] })
  await screen.getByRole('button', { name: 'Open navigation' }).click()
  const drawer = screen.getByRole('dialog', { name: 'Sidebar' })
  await expect.element(drawer).toBeVisible()
  expect(drawer.element().querySelector('.section-panel-resizer')).toBeNull()
  expect(drawer.element().getBoundingClientRect().width).toBeCloseTo(336, 1)
  expect(
    drawer
      .getByRole('navigation', { name: 'Settings' })
      .element()
      .getBoundingClientRect().width
  ).toBeCloseTo(288, 1)
  await userEvent.keyboard('{Escape}')
  await expect.element(drawer).not.toBeInTheDocument()
})

it('keeps one navigation entry and one create action across drawer breakpoints', async () => {
  await page.viewport(826, 979)
  const screen = await renderRoute('/agents', { claws: [] })
  const menu = screen.getByRole('button', { name: 'Open navigation' })
  const drawer = screen.getByRole('dialog', { name: 'Sidebar' })
  await expect.element(menu).toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: 'Search agents' }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: /Filter & sort/ }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: 'More ways to add an agent' }))
    .toBeVisible()
  for (const [width, height, bar] of [
    [320, 979, 54],
    [390, 979, 54],
    [640, 979, 54],
    [641, 979, 58],
    [767, 979, 58],
    [768, 979, 58],
    [826, 979, 58],
    [900, 979, 58],
    [932, 460, 54],
  ]) {
    await page.viewport(width, height)
    await expect
      .poll(() => menu.element().closest('header')?.offsetHeight)
      .toBe(bar)
    expect(menu.elements()).toHaveLength(1)
    expect(document.querySelectorAll('a[href="/create-agent"]')).toHaveLength(1)
  }
  await menu.click()
  await expect.element(drawer).toBeVisible()
  await page.viewport(901, 979)
  await expect.element(drawer).not.toBeInTheDocument()
  await expect.element(menu).not.toBeInTheDocument()
  await page.viewport(900, 979)
  await expect.element(menu).toBeVisible()
  await expect.element(drawer).not.toBeInTheDocument()
})

it('bounds and restores the shared desktop section width', async () => {
  await page.viewport(1132, 979)
  const key = 'section-panel-width'
  const previous = localStorage.getItem(key)
  try {
    localStorage.setItem(key, '9999')
    const screen = await renderRoute('/settings/general', { claws: [] })
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' })
    await expect.element(handle).toBeVisible()
    const width = () =>
      document.getElementById('section-panel')!.getBoundingClientRect().width
    expect(width()).toBe(258)
    ;(handle.element() as HTMLElement).focus()
    await userEvent.keyboard('{End}{ArrowRight}')
    expect(width()).toBe(400)
    expect(localStorage.getItem(key)).toBe('400')
    await userEvent.keyboard('{Home}{ArrowLeft}')
    expect(width()).toBe(240)
    await userEvent.keyboard('{ArrowRight}')
    expect(width()).toBe(263)
    await screen.router.navigate({ to: '/agents' })
    await expect.element(handle).not.toBeInTheDocument()
    await screen.router.navigate({ to: '/customize' })
    await expect.element(handle).toHaveAttribute('aria-valuenow', '263')
    expect(width()).toBe(263)
    await handle.dblClick()
    expect(width()).toBe(258)
  } finally {
    if (previous === null) localStorage.removeItem(key)
    else localStorage.setItem(key, previous)
  }
})
