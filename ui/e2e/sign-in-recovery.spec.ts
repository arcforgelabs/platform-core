import { expect, test, type Page } from '@playwright/test'
import { admin, createUser, password, signInUrl, CONSOLE } from './keycloak'

test('a lost restart returns to a fresh app entry without touching another tab', async ({
  page,
  context,
  browser,
}) => {
  // Give the disposable realm the same client ID as the Platform Worker.
  const clients = await admin('/clients?clientId=console-signin')
  if ((await clients.json()).length === 0) {
    await admin('/clients', {
      method: 'POST',
      body: JSON.stringify({
        clientId: 'console-signin',
        enabled: true,
        publicClient: true,
        standardFlowEnabled: true,
        redirectUris: [CONSOLE],
        attributes: { 'pkce.code.challenge.method': 'S256' },
      }),
    })
  }

  const start = new URL(signInUrl())
  start.searchParams.set('client_id', 'console-signin')
  await page.goto(start.href)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  const restart = await restartUrl(page)
  expect(restart).toContain('/login-actions/restart')

  // A clean browser visiting an old bookmark has no restart state. Start
  // a separate normal sign-in in that browser after showing recovery.
  const clean = await browser.newContext(test.info().project.use)
  try {
    const recovery = await clean.newPage()
    expect(recovery.viewportSize()).toEqual(page.viewportSize())
    const recoveryScripts: string[] = []
    recovery.on('request', (request) => {
      if (request.resourceType() === 'script') recoveryScripts.push(request.url())
    })
    await recovery.goto(restart)
    await expect(recovery.getByRole('heading', {
      name: 'We couldn’t resume this sign-in',
    })).toBeVisible()
    const retry = recovery.getByRole('link', { name: 'Sign in again' })
    await expect(retry).toHaveAttribute('href', 'https://platform.arcforge.au/')

    const other = await clean.newPage()
    const user = await createUser([])
    await password(other, user.username, user.password)
    await other.waitForURL((url) => url.href.startsWith(CONSOLE))
    expect(new URL(other.url()).searchParams.get('code')).toBeTruthy()
    await expect(retry).toBeVisible()
    expect(recovery.url()).toBe(restart)
    expect(recoveryScripts.some((url) => new URL(url).pathname.endsWith("/authChecker.js"))).toBe(false)

    const original = await context.newPage()
    await original.goto(signInUrl())
    const unrecognized = await restartUrl(original)
    const fallback = await browser.newContext(test.info().project.use)
    try {
      const fallbackPage = await fallback.newPage()
      expect(fallbackPage.viewportSize()).toEqual(page.viewportSize())
      await fallbackPage.goto(unrecognized)
      await expect(fallbackPage.getByRole('link', { name: 'Open Platform' }))
        .toHaveAttribute('href', 'https://platform.arcforge.au/')
      await expect(fallbackPage.getByText(/Open the app you were trying to use/)).toBeVisible()
    } finally {
      await fallback.close()
    }
  } finally {
    await clean.close()
  }
})

async function restartUrl(page: Page) {
  return page.evaluate(() => {
    const { kcContext } = window as unknown as {
      kcContext: { url: { loginRestartFlowUrl: string } }
    }
    return new URL(kcContext.url.loginRestartFlowUrl, location.href).href
  })
}
