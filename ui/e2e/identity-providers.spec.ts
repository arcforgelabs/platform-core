import { randomUUID } from 'node:crypto'
import { type Page, expect, test } from '@playwright/test'
import {
  AMR,
  AMR_AGE,
  KC,
  SECOND_STEP_ROLE,
  SECURITY_KEY_ROLE,
  addExecution,
  addSubflow,
  admin,
  adminAt,
  amr,
  createUser,
  expectConsole,
  grantRole,
  lastMailLink,
  nextCode,
  roleCondition,
  signInUrl,
  useArcforgeBrowserFlow,
  useSigninRules,
  withCode,
} from './keycloak'

// Sign-in with an outside provider (tofu/keycloak/identity-providers.tf) on
// the real Keycloak. A second realm, "upstream", stands in for Google,
// Microsoft or GitHub: Keycloak brokers each of them the same way. The test
// proves the two rules of that file: while self sign-up is off, a provider
// only joins an account that exists, after the person proves it is theirs;
// and the second step and the account's sign-in rules still run after a
// provider sign-in.

const UPSTREAM = 'upstream'
const UPSTREAM_SECRET = 'local-test-only-upstream-secret'
const FIRST = 'arcforge first provider sign-in'
const AFTER = 'arcforge after provider'
// Keycloak calls the provider's token and userinfo endpoints itself. In CI it
// runs in a container, where the host's port is not reachable, so CI names
// its own address (KC_BACKCHANNEL_URL); a local Keycloak uses KC.
const BACKCHANNEL = process.env.KC_BACKCHANNEL_URL ?? KC

async function flowExists(alias: string) {
  const flows = (await (await admin('/authentication/flows')).json()) as { alias: string }[]
  return flows.some((f) => f.alias === alias)
}

async function topFlow(alias: string) {
  await admin('/authentication/flows', {
    method: 'POST',
    body: JSON.stringify({ alias, providerId: 'basic-flow', topLevel: true, builtIn: false, description: alias }),
  })
}

// The two flows, as tofu/keycloak makes them (a realm import cannot).
async function useProviderFlows() {
  if (!(await flowExists(FIRST))) {
    await topFlow(FIRST)
    await addExecution(FIRST, 'idp-detect-existing-broker-user', 'REQUIRED')
    const prove = `${FIRST} prove`
    await addSubflow(FIRST, prove, 'REQUIRED')
    await addExecution(prove, 'idp-email-verification', 'ALTERNATIVE')
    await addExecution(prove, 'idp-username-password-form', 'ALTERNATIVE')
  }
  if (!(await flowExists(AFTER))) {
    await topFlow(AFTER)
    // Keycloak fails a flow in which no step ran, so a person with no
    // second step and no rule needs one step that always passes.
    await addExecution(AFTER, 'allow-access-authenticator', 'REQUIRED')
    const own = `${AFTER} second step`
    await addSubflow(AFTER, own)
    await addExecution(own, 'conditional-user-configured', 'REQUIRED')
    await roleCondition(own, SECOND_STEP_ROLE, true, 'arcforge-provider-optional-not-rule')
    await roleCondition(own, SECURITY_KEY_ROLE, true, 'arcforge-provider-optional-not-key')
    await addExecution(own, 'auth-otp-form', 'ALTERNATIVE', ['arcforge-provider-amr-optional-otp', { [AMR]: 'otp', ...AMR_AGE }])
    await addExecution(own, 'webauthn-authenticator', 'ALTERNATIVE', ['arcforge-provider-amr-optional-webauthn', { [AMR]: 'hwk', ...AMR_AGE }])
    await addExecution(own, 'auth-recovery-authn-code-form', 'ALTERNATIVE')
    const rule = `${AFTER} second step rule`
    await addSubflow(AFTER, rule)
    await roleCondition(rule, SECOND_STEP_ROLE, false, 'arcforge-provider-rule-role')
    await roleCondition(rule, SECURITY_KEY_ROLE, true, 'arcforge-provider-rule-not-key')
    const has = `${rule} set up`
    await addSubflow(rule, has)
    await addExecution(has, 'conditional-user-configured', 'REQUIRED')
    await addExecution(has, 'auth-otp-form', 'ALTERNATIVE', ['arcforge-provider-amr-rule-otp', { [AMR]: 'otp', ...AMR_AGE }])
    await addExecution(has, 'webauthn-authenticator', 'ALTERNATIVE', ['arcforge-provider-amr-rule-webauthn', { [AMR]: 'hwk', ...AMR_AGE }])
    await addExecution(has, 'auth-recovery-authn-code-form', 'ALTERNATIVE')
    const none = `${rule} none yet`
    await addSubflow(rule, none)
    await addExecution(none, 'conditional-credential', 'REQUIRED', ['arcforge-provider-rule-none-yet', { credentials: 'otp##webauthn##recovery-authn-codes', included: 'false' }])
    await addExecution(none, 'auth-otp-form', 'REQUIRED', ['arcforge-provider-amr-rule-new-otp', { [AMR]: 'otp', ...AMR_AGE }])
    const key = `${AFTER} security key rule`
    await addSubflow(AFTER, key)
    await roleCondition(key, SECURITY_KEY_ROLE, false, 'arcforge-provider-rule-security-key')
    await addExecution(key, 'webauthn-authenticator', 'REQUIRED', ['arcforge-provider-amr-key', { [AMR]: 'hwk', ...AMR_AGE }])
  }
}

// The stand-in provider: its own realm and one client for the arcforge
// broker, then the provider in arcforge, as tofu/keycloak makes Google.
async function useUpstream() {
  const realms = (await (await adminAt('', '')).json()) as { realm: string }[]
  if (!realms.some((r) => r.realm === UPSTREAM)) {
    await adminAt('', '', {
      method: 'POST',
      body: JSON.stringify({ realm: UPSTREAM, enabled: true, sslRequired: 'none' }),
    })
    await adminAt(UPSTREAM, '/clients', {
      method: 'POST',
      body: JSON.stringify({
        clientId: 'arcforge', enabled: true, publicClient: false, secret: UPSTREAM_SECRET,
        standardFlowEnabled: true, directAccessGrantsEnabled: false,
        redirectUris: [`${KC}/realms/arcforge/broker/${UPSTREAM}/endpoint`],
      }),
    })
  }
  const existing = (await (await admin('/identity-provider/instances')).json()) as { alias: string }[]
  if (!existing.some((p) => p.alias === UPSTREAM)) {
    const oidc = `${KC}/realms/${UPSTREAM}/protocol/openid-connect`
    const back = `${BACKCHANNEL}/realms/${UPSTREAM}/protocol/openid-connect`
    await admin('/identity-provider/instances', {
      method: 'POST',
      body: JSON.stringify({
        alias: UPSTREAM, displayName: 'Upstream', providerId: 'oidc', enabled: true,
        trustEmail: true, storeToken: false,
        firstBrokerLoginFlowAlias: FIRST, postBrokerLoginFlowAlias: AFTER,
        config: {
          // The access token names the browser's address as its issuer, which
          // the back-channel userinfo call refuses; the ID token has the claims.
          authorizationUrl: `${oidc}/auth`, tokenUrl: `${back}/token`, disableUserInfo: 'true',
          clientId: 'arcforge', clientSecret: UPSTREAM_SECRET, clientAuthMethod: 'client_secret_post',
          defaultScope: 'openid email profile', syncMode: 'IMPORT', guiOrder: '1',
        },
      }),
    })
  }
}

// A person at the stand-in provider, with a checked email.
async function upstreamUser(email: string) {
  const password = `pw-${randomUUID()}`
  await adminAt(UPSTREAM, '/users', {
    method: 'POST',
    body: JSON.stringify({
      username: email, email, emailVerified: true, enabled: true, firstName: 'Test', lastName: 'Person',
      credentials: [{ type: 'password', value: password, temporary: false }],
    }),
  })
  return password
}

// Tap the provider button on our sign-in page, then sign in at the provider.
async function viaProvider(page: Page, email: string, password: string) {
  await page.goto(signInUrl())
  await page.getByRole('link', { name: 'Continue with Upstream' }).click()
  await page.locator('#username').fill(email)
  await page.locator('#password').fill(password)
  await page.locator('#kc-login').click()
}

test.beforeAll(async () => {
  await useArcforgeBrowserFlow()
  await useSigninRules()
  await useProviderFlows()
  await useUpstream()
})

test('the sign-in form comes before the provider option', async ({ page }) => {
  await page.goto(signInUrl())
  const provider = page.getByRole('link', { name: 'Continue with Upstream' })
  const separator = page.getByRole('separator')
  const submit = page.getByRole('button', { name: 'Sign in', exact: true })
  await expect(page.getByLabel('Username or email')).toBeVisible()
  await expect(submit).toBeVisible()
  await expect(separator).toHaveText('or')
  await expect(provider).toBeVisible()
  const [form, divider, option] = await Promise.all([submit.boundingBox(), separator.boundingBox(), provider.boundingBox()])
  expect(form!.y + form!.height).toBeLessThan(divider!.y)
  expect(divider!.y + divider!.height).toBeLessThan(option!.y)
})

test('a provider sign-in with no Arc Forge account makes no account', async ({ page }) => {
  const email = `e2e-${randomUUID().slice(0, 8)}@example.test`
  const pw = await upstreamUser(email)
  await viaProvider(page, email, pw)
  await expect(page.getByText(`There is no Arc Forge account for ${email}.`)).toBeVisible()
  const found = (await (await admin(`/users?exact=true&email=${encodeURIComponent(email)}`)).json()) as unknown[]
  expect(found).toHaveLength(0)
})

test('a provider joins an account that exists after the email link, then signs in by itself', async ({ page }) => {
  const user = await createUser([])
  const email = `${user.username}@example.test`
  const pw = await upstreamUser(email)

  await test.step('first time: Keycloak sends a link to the account address', async () => {
    await viaProvider(page, email, pw)
    await expect(page.getByText(/email/i).first()).toBeVisible()
    await page.goto(await lastMailLink(email))
    await expectConsole(page)
  })

  await test.step('next time: the provider signs the person in', async () => {
    await page.context().clearCookies()
    await viaProvider(page, email, pw)
    await expectConsole(page)
  })
})

test('a provider sign-in still asks for the person own second step', async ({ page }) => {
  const user = await createUser(['CONFIGURE_TOTP'])
  const key = await withCode(page, user)
  const email = `${user.username}@example.test`
  const pw = await upstreamUser(email)
  await page.context().clearCookies()

  await viaProvider(page, email, pw)
  await page.goto(await lastMailLink(email))
  await page.getByLabel('Code from your authenticator app').fill(await nextCode(key))
  // The code page sends itself on the last digit.
  await expectConsole(page)
  expect(await amr(page)).toContain('otp')
})

test('second step required: a provider sign-in sets one up first', async ({ page }) => {
  const user = await createUser([])
  await grantRole(user.username, SECOND_STEP_ROLE)
  const email = `${user.username}@example.test`
  const pw = await upstreamUser(email)

  await viaProvider(page, email, pw)
  await page.goto(await lastMailLink(email))
  await expect(page.getByRole('heading', { name: 'Set up two-step sign-in' })).toBeVisible()
})
