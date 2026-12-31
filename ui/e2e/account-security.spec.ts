import { type Page, expect, test } from '@playwright/test'
import {
  KC,
  createUser,
  credentials,
  expectConsole,
  freshPage,
  lastMailLink,
  nextCode,
  password,
  signInUrl,
  withCode,
  useArcforgeBrowserFlow,
  removeCredentials,
  useArcforgeResetFlow,
} from './keycloak'

// Self-service sign-in security, as the console's Security page sends a
// person to it: Keycloak's own account page, Signing in, with the arcforge
// sign-in pages for each step. Also the forgotten-password email, which
// must not get past the second step.

const SIGNING_IN = `${KC}/realms/arcforge/account/account-security/signing-in`

test.beforeAll(async () => {
  await useArcforgeBrowserFlow()
  await useArcforgeResetFlow()
})

// "Set up" on Signing in. At phone width Keycloak hides it in a menu next
// to the section heading.
async function setUp(p: Page, type: string) {
  const create = p.getByTestId(`${type}/create`)
  if (await create.isVisible()) return create.click()
  await create
    .locator('xpath=preceding::button[contains(@class, "pf-v5-c-menu-toggle")][1]')
    .click()
  await p.getByRole('menuitem', { name: /^Set up/ }).click()
}

test('a forgotten password resets by email, and still asks for the code', async ({
  page,
  browser,
}) => {
  const user = await createUser(['CONFIGURE_TOTP'])
  const key = await withCode(page, user)
  const email = `${user.username}@example.test`
  const newPassword = `new-${user.password}`

  const p = await freshPage(browser)
  await test.step('the sign-in page sends a reset link', async () => {
    await p.goto(signInUrl())
    await p.getByRole('link', { name: 'Forgot password?' }).click()
    await expect(
      p.getByRole('heading', { name: 'Reset your password' })
    ).toBeVisible()
    await p.getByLabel('Username or email').fill(email)
    await p.getByRole('button', { name: 'Send reset link' }).click()
    await expect(p.getByRole('status')).toContainText('email')
  })

  await test.step('the link asks for the code, not for a new code app', async () => {
    await p.goto(await lastMailLink(email))
    await expect(
      p.getByRole('heading', { name: 'Set up two-step sign-in' })
    ).toBeHidden()
    const code = p.getByLabel('Code from your authenticator app')
    await expect(code).toBeVisible()
    await code.fill(await nextCode(key))
    // The code page sends itself on the last digit.
  })

  await test.step('then the person sets a new password', async () => {
    await expect(
      p.getByRole('heading', { name: 'Update password' })
    ).toBeVisible()
    await p.getByLabel('New Password').fill(newPassword)
    await p.getByLabel('Confirm password').fill(newPassword)
    await p.getByRole('button', { name: 'Submit' }).click()
    await expectConsole(p)
    // The one code app is still the only one: the email replaced nothing.
    expect(await credentials(user.username, 'otp')).toHaveLength(1)
  })

  await test.step('the new password and the same app sign in', async () => {
    const q = await freshPage(browser)
    await password(q, user.username, newPassword)
    await q.getByLabel('Code from your authenticator app').fill(await nextCode(key))
    // The code page sends itself on the last digit.
    await expectConsole(q)
  })
})

test('the account page changes the password, code apps and recovery codes', async ({
  page,
  browser,
}) => {
  const user = await createUser(['CONFIGURE_TOTP'])
  const key = await withCode(page, user)
  const newPassword = `new-${user.password}`
  let newKey = ''

  const p = await freshPage(browser)
  await test.step('sign in to Signing in', async () => {
    await p.goto(SIGNING_IN)
    await p.getByLabel('Username or email').fill(user.username)
    await p.getByLabel('Password', { exact: true }).fill(user.password)
    await p.getByRole('button', { name: 'Sign in', exact: true }).click()
    await p.getByLabel('Code from your authenticator app').fill(await nextCode(key))
    // The code page sends itself on the last digit.
    await expect(p.getByRole('heading', { name: 'Signing in' })).toBeVisible()
  })

  await test.step('change the password', async () => {
    await p.getByRole('button', { name: 'Update' }).click()
    await p.getByLabel('New Password').fill(newPassword)
    await p.getByLabel('Confirm password').fill(newPassword)
    await p.getByRole('button', { name: 'Submit' }).click()
    await expect(p.getByRole('heading', { name: 'Signing in' })).toBeVisible()
  })

  await test.step('make a sheet of recovery codes', async () => {
    await setUp(p, 'recovery-authn-codes')
    await expect(
      p.getByRole('heading', { name: 'Save your recovery codes' })
    ).toBeVisible()
    await p.getByLabel('I saved these codes').check()
    await p.getByRole('button', { name: 'Continue' }).click()
    await expect(p.getByRole('heading', { name: 'Signing in' })).toBeVisible()
    expect(
      await credentials(user.username, 'recovery-authn-codes')
    ).toHaveLength(1)
  })

  await test.step('add a second code app, then remove the first', async () => {
    await setUp(p, 'otp')
    await p.getByText("Can't scan? Use a setup key").click()
    const second = (
      await p.locator('#kc-totp-secret-key').innerText()
    ).trim()
    await p.getByLabel('Code from the app').fill(await nextCode(second))
    await p.getByLabel('Name this device').fill('New phone')
    await p.getByRole('button', { name: 'Verify' }).click()
    await expect(p.getByRole('heading', { name: 'Signing in' })).toBeVisible()
    expect(await credentials(user.username, 'otp')).toHaveLength(2)
    newKey = second
  })

  await test.step('remove the old code app', async () => {
    const apps = p.getByRole('list', { name: 'credential list' }).nth(1)
    await apps.getByRole('listitem').filter({ hasText: 'otp' }).getByRole('button', { name: 'Delete' }).click()
    await p.getByRole('button', { name: 'Confirm deletion' }).click()
    await expect(p.getByRole('heading', { name: 'Signing in' })).toBeVisible()
    expect(await credentials(user.username, 'otp')).toHaveLength(1)
  })

  await test.step('the new password signs in with the new app', async () => {
    const q = await freshPage(browser)
    await password(q, user.username, newPassword)
    // Keycloak may offer the recovery sheet first; the person picks the app.
    await q.getByRole('button', { name: 'Try another way' }).click()
    await q.getByRole('button', { name: /^Authenticator/ }).click()
    await q
      .getByLabel('Code from your authenticator app')
      .fill(await nextCode(newKey))
    // The code page sends itself on the last digit.
    await expectConsole(q)
  })
})

test('a person may turn two-step sign-in off', async ({ page, browser }) => {
  const user = await createUser(['CONFIGURE_TOTP'])
  await withCode(page, user)
  // The person removed their only code app on the account page (Delete,
  // then Confirm deletion, as in the test above). Their choice (
  // 11 Nov 2026): the password alone signs them in.
  await removeCredentials(user.username, 'otp')

  const p = await freshPage(browser)
  await password(p, user.username, user.password)
  await expectConsole(p)
})
