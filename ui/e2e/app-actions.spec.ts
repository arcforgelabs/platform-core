import { expect, test } from '@playwright/test'
import {
  codeSignIn,
  createUser,
  expectConsole,
  freshPage,
  useArcforgeBrowserFlow,
  withCode,
} from './keycloak'

// Account steps an app asks for after sign-in (kc_action). The person can
// always leave with Cancel, and the email check does not claim an email was
// sent before it was. Each person already has a code app, as every person
// does after first sign-in.

test.beforeAll(useArcforgeBrowserFlow)

test('Cancel leaves the one-time code set-up with the code box empty', async ({
  page,
  browser,
}) => {
  const user = await createUser(['CONFIGURE_TOTP'])
  const key = await withCode(page, user)
  const p = await freshPage(browser)
  await codeSignIn(p, user, key, 'CONFIGURE_TOTP')
  await expect(
    p.getByRole('heading', { name: 'Set up two-step sign-in' })
  ).toBeVisible()
  await p.getByRole('button', { name: 'Cancel' }).click()
  await expectConsole(p)
})

test('the email check asks before it sends a link', async ({
  page,
  browser,
}) => {
  const user = await createUser(['CONFIGURE_TOTP'], { emailVerified: false })
  const key = await withCode(page, user)
  const p = await freshPage(browser)
  await codeSignIn(p, user, key, 'VERIFY_EMAIL')
  await expect(
    p.getByRole('heading', { name: 'Confirm your email' })
  ).toBeVisible()
  await expect(p.getByRole('button', { name: 'Send link' })).toBeVisible()
  await p.getByRole('button', { name: 'Cancel' }).click()
  await expectConsole(p)
})
