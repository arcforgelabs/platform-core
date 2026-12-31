import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  page.on('request', (request) => {
    expect(['GET', 'HEAD', 'OPTIONS']).toContain(request.method())
  })
})

test('an invite preview survives stale navigation until reload', async ({
  page,
}) => {
  await page.goto('/team')
  await page.getByRole('button', { name: 'Invite', exact: true }).click()
  await page
    .getByLabel('Email', { exact: true })
    .fill('lifetime@invite.example')
  await page
    .getByRole('button', { name: 'Preview invite', exact: true })
    .click()
  await expect(
    page.getByText('lifetime@invite.example', { exact: true })
  ).toBeVisible()
  await page.waitForTimeout(11_500)
  await page.getByRole('link', { name: 'Usage', exact: true }).click()
  await page.getByRole('link', { name: 'Billing', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Usage & Billing', level: 1 })
  ).toBeVisible()
  await expect(
    page
      .getByRole('navigation', { name: 'Usage and billing' })
      .getByRole('link', { name: 'Billing' })
  ).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('#section-panel')).toHaveCount(0)
  await page.getByRole('link', { name: 'People', exact: true }).click()
  await page.waitForLoadState('networkidle')
  await expect(
    page.getByText('lifetime@invite.example', { exact: true })
  ).toBeVisible()
  await page.reload()
  await expect(page.getByText('Jordan Lee', { exact: true })).toBeVisible()
  await expect(
    page.getByText('lifetime@invite.example', { exact: true })
  ).toHaveCount(0)
})

test('model choice survives stale navigation and reopen until reload', async ({
  page,
}) => {
  await page.goto('/billing')
  const settings = page.getByRole('button', {
    name: 'Model settings',
    exact: true,
  })
  await settings.click()
  await page.getByRole('radio', { name: /^Both/ }).check()
  await page
    .getByRole('button', { name: 'Preview choice', exact: true })
    .click()
  await expect(
    page.getByText('Demo choice saved for this page session only.')
  ).toBeVisible()
  await page.waitForTimeout(11_500)
  await page.getByRole('link', { name: 'People', exact: true }).click()
  await page.getByRole('heading', { name: 'Permissions', exact: true }).waitFor()
  await page.getByRole('link', { name: 'Usage', exact: true }).click()
  await page.getByRole('link', { name: 'Billing', exact: true }).click()
  await settings.click()
  await page.waitForLoadState('networkidle')
  await settings.click()
  await settings.click()
  await expect(page.getByRole('radio', { name: /^Both/ })).toBeChecked()
  await page.reload()
  await settings.click()
  await expect(
    page.getByRole('radio', { name: /^Included plan/ })
  ).toBeChecked()
})

test.describe('Agents without hover', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('shows the Open label without interaction', async ({ page }) => {
    await page.goto('/agents')
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true)
    const label = page
      .getByRole('link', { name: 'Open Acme assistant' })
      .getByText('Open', { exact: true })
    await expect(label).toHaveCSS('opacity', '1')
    await expect.poll(() => label.evaluate((el) =>
      el.clientWidth > 0 && el.clientWidth >= el.scrollWidth
    )).toBe(true)
  })
})
