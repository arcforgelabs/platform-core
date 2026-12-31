import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import {
  CONSOLE,
  KC,
  admin,
  adminToken,
  expectConsole,
  freshPage,
  lastMailLink,
  signInUrl,
  useSelfSignUp,
} from './keycloak'

// Self sign-up on the real Keycloak with the arcforge theme, as
// tofu/keycloak sets it when self_registration_enabled is true. A new person
// registers, sets a password, checks their email and lands on the console.

test('the sign-in page has no sign-up link while sign-up is off', async ({
  page,
}) => {
  await page.goto(signInUrl())
  await expect(
    page.getByRole('heading', { name: 'Sign in', exact: true })
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Sign up', exact: true })
  ).toBeHidden()
})

test.describe('with sign-up on', () => {
  let restore: () => Promise<void>
  test.beforeAll(async () => {
    restore = await useSelfSignUp()
  })
  test.afterAll(async () => restore())

  test('register, set a password, check the email, land on the console', async ({
    page,
    browser,
  }) => {
    const email = `e2e-${randomUUID().slice(0, 8)}@example.test`
    const pw = `pw-${randomUUID()}`

    await test.step('the sign-in page links to sign-up', async () => {
      await page.goto(signInUrl())
      await page.getByRole('link', { name: 'Sign up', exact: true }).click()
      await expect(
        page.getByRole('heading', { name: 'Create your account' })
      ).toBeVisible()
    })

    await test.step('the form takes the email only', async () => {
      // Email is the username, and the password comes after the email
      // check is sent, so the form has neither box.
      await expect(page.getByLabel('Username')).toHaveCount(0)
      await expect(page.locator('input[type=password]')).toHaveCount(0)
      const create = page.getByRole('button', { name: 'Continue' })
      await expect(create).toBeDisabled()
      // profile.tf lets only admins edit email; sign-up still takes it.
      await expect(page.getByLabel('First name')).toHaveCount(0)
      await expect(page.getByLabel('Last name')).toHaveCount(0)
      await page.getByLabel('Email').fill(email)
      await create.click()
    })

    await test.step('then a password', async () => {
      await expect(
        page.getByText('Choose a password for your sign-in.')
      ).toBeVisible()
      await page.getByLabel('New Password').fill(pw)
      await page.getByLabel('Confirm password').fill(pw)
      await page.getByRole('button', { name: 'Submit' }).click()
    })

    await test.step('then the email check, and only then the console', async () => {
      await expect(
        page.getByRole('heading', { name: 'Check your email' })
      ).toBeVisible()
      await expect(page.getByText(email)).toBeVisible()
      await page.goto(await lastMailLink(email))
      await expectConsole(page)
    })

    await test.step('the email and password sign in again', async () => {
      const p = await freshPage(browser)
      await p.goto(signInUrl())
      await p.getByLabel('Email').fill(email)
      await p.getByLabel('Password', { exact: true }).fill(pw)
      await p.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expectConsole(p)
    })

    await test.step('the same email cannot register twice', async () => {
      const p = await freshPage(browser)
      await p.goto(signInUrl())
      await p.getByRole('link', { name: 'Sign up', exact: true }).click()
      await p.getByLabel('Email').fill(email)
      await p.getByRole('button', { name: 'Continue' }).click()
      await expect(p.getByText('Email already exists.')).toBeVisible()
    })
  })

  // An account invite runs under Keycloak's built-in `account` client. When
  // the person opens the email check link in a new tab, the old "Check your
  // email" tab follows to the console. Before the theme fix it went to a
  // Keycloak restart link and showed "Invalid parameter: redirect_uri"
  //.
  test('an invite sign-up: the old tab follows the email check to the console', async ({
    browser,
  }) => {
    const email = `e2e-${randomUUID().slice(0, 8)}@example.test`
    const pw = `pw-${randomUUID()}`
    const alias = `e2e${randomUUID().slice(0, 8)}`
    const made = await admin('/organizations', {
      method: 'POST',
      body: JSON.stringify({
        name: alias,
        alias,
        enabled: true,
        redirectUrl: CONSOLE,
        domains: [{ name: `${alias}.test` }],
      }),
    })
    expect(made.status).toBe(201)
    const orgId = made.headers.get('location')!.split('/').pop()!
    // invite-user takes a form, not JSON, so this call skips admin().
    const invited = await fetch(
      `${KC}/admin/realms/arcforge/organizations/${orgId}/members/invite-user`,
      {
        method: 'POST',
        body: new URLSearchParams({ email }),
        headers: { authorization: `Bearer ${await adminToken()}` },
      }
    )
    expect(invited.status).toBe(204)

    const first = await freshPage(browser)
    await first.goto(await lastMailLink(email))
    await expect(
      first.getByRole('heading', { name: 'Create your account' })
    ).toBeVisible()
    await first.getByRole('button', { name: 'Continue' }).click()
    await first.getByLabel('New Password').fill(pw)
    await first.getByLabel('Confirm password').fill(pw)
    await first.getByRole('button', { name: 'Submit' }).click()
    await expect(
      first.getByRole('heading', { name: 'Check your email' })
    ).toBeVisible()

    const second = await first.context().newPage()
    await second.goto(await lastMailLink(email))
    await expectConsole(second)

    await first.waitForURL((u) => u.href.startsWith(CONSOLE))
    await expect(first.getByText('Invalid parameter')).toHaveCount(0)
  })
})
