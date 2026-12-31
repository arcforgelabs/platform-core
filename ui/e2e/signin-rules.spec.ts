import { type BrowserContext, type Page, expect, test } from '@playwright/test'
import {
  SECOND_STEP_ROLE,
  SECURITY_KEY_ROLE,
  amr,
  KC,
  codeSignIn,
  createUser,
  credentials,
  expectConsole,
  freshPage,
  grantRole,
  nextCode,
  password,
  useArcforgeBrowserFlow,
  useSigninRules,
  withCode,
} from './keycloak'

// The account sign-in rule (tofu/keycloak/signin-rules.tf) on the real
// Keycloak: with no rule the second step stays the person's choice; "second
// step required" makes a person with none set one up and asks each time;
// "security key required" asks for a security key each time, and a code app
// is not enough. The amr claim names the methods, for Cloudflare Access.

test.beforeAll(async () => {
  await useArcforgeBrowserFlow()
  await useSigninRules()
})

async function securityKey(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'usb',
      hasResidentKey: false,
      hasUserVerification: true,
      isUserVerified: true,
    },
  })
  return { cdp, authenticatorId }
}

test('no rule: a person with no second step signs in with a password', async ({ page }) => {
  const user = await createUser([])
  await password(page, user.username, user.password)
  await expectConsole(page)
  expect(await amr(page)).toEqual(['pwd'])
})

test('second step required: set up, then asked once each time', async ({ page, browser }) => {
  const user = await createUser([])
  await grantRole(user.username, SECOND_STEP_ROLE)
  let key = ''

  await test.step('a person with no second step must set one up', async () => {
    await password(page, user.username, user.password)
    await expect(page.getByRole('heading', { name: 'Set up two-step sign-in' })).toBeVisible()
    await page.getByText("Can't scan? Use a setup key").click()
    key = (await page.locator('#kc-totp-secret-key').innerText()).trim()
    await page.getByLabel('Code from the app').fill(await nextCode(key))
    await page.getByRole('button', { name: 'Verify' }).click()
    await expectConsole(page)
  })

  await test.step('the next sign-in asks for the code once', async () => {
    const p = await freshPage(browser)
    await codeSignIn(p, user, key)
    await expectConsole(p)
    expect(await amr(p)).toEqual(['pwd', 'otp'])
  })
})

test('second step required: a person who had one is asked once, not twice', async ({ page, browser }) => {
  const user = await createUser(['CONFIGURE_TOTP'])
  const key = await withCode(page, user)
  await grantRole(user.username, SECOND_STEP_ROLE)
  const p = await freshPage(browser)
  await codeSignIn(p, user, key)
  await expectConsole(p)
  expect(await amr(p)).toEqual(['pwd', 'otp'])
})

test('security key required: a code app is not enough', async ({ page, browser }) => {
  const user = await createUser(['CONFIGURE_TOTP'])
  await withCode(page, user)
  await grantRole(user.username, SECURITY_KEY_ROLE)

  await test.step('with no security key, the code app does not sign in', async () => {
    const p = await freshPage(browser)
    await password(p, user.username, user.password)
    await expect(p.getByLabel('Code from your authenticator app')).toHaveCount(0)
    await p.waitForTimeout(2_000)
    expect(p.url().startsWith(KC)).toBe(true)
  })

  const context = await browser.newContext(test.info().project.use)
  const p = await context.newPage()
  const first = await securityKey(context, p)

  await test.step('the person adds a security key, and it signs them in', async () => {
    await password(p, user.username, user.password)
    // The rule asks the person to add a security key (Keycloak's
    // webauthn-register page; the key answers the browser's request).
    await p.getByRole('button', { name: 'Add a passkey' }).click()
    await expectConsole(p)
    expect(await credentials(user.username, 'webauthn')).toHaveLength(1)
    // Adding the key is a set-up step, not a use of it: this sign-in names
    // only the password, so a door that asks for "hwk" refuses it once.
    expect(await amr(p)).toEqual(['pwd'])
  })

  await test.step('the next sign-in asks for the same security key', async () => {
    const { credentials: keys } = await first.cdp.send('WebAuthn.getCredentials', {
      authenticatorId: first.authenticatorId,
    })
    const other = await browser.newContext(test.info().project.use)
    const q = await other.newPage()
    const same = await securityKey(other, q)
    await same.cdp.send('WebAuthn.addCredential', { authenticatorId: same.authenticatorId, credential: keys[0] })
    await password(q, user.username, user.password)
    await q.getByRole('button', { name: 'Use security key' }).click()
    await expectConsole(q)
    expect(await amr(q)).toEqual(['pwd', 'hwk'])
  })
})
