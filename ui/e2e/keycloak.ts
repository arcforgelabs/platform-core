import { createHmac, randomUUID } from 'node:crypto'
import { type Browser, type Page, expect, test } from '@playwright/test'

// Test helpers for a throwaway Keycloak. The admin password is a local test
// value set when the test container starts, never a real credential.
export const KC = process.env.KC_URL ?? 'http://localhost:8089'
const ADMIN_USER = process.env.KC_ADMIN_USER ?? 'admin'
const ADMIN_PASSWORD = process.env.KC_ADMIN_PASSWORD ?? 'local-test-only'
export const CONSOLE = 'http://localhost:4173/'

export async function adminToken() {
  const res = await fetch(
    `${KC}/realms/master/protocol/openid-connect/token`,
    {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'password',
        client_id: 'admin-cli',
        username: ADMIN_USER,
        password: ADMIN_PASSWORD,
      }),
    }
  )
  if (!res.ok) throw new Error(`admin token: ${res.status}`)
  return ((await res.json()) as { access_token: string }).access_token
}

export async function admin(path: string, init: RequestInit = {}) {
  return adminAt('arcforge', path, init)
}

// The admin API of any realm of the test Keycloak ('' for the realm list).
export async function adminAt(realm: string, path: string, init: RequestInit = {}) {
  const base = realm ? `${KC}/admin/realms/${realm}` : `${KC}/admin/realms`
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${await adminToken()}`,
      'content-type': 'application/json',
    },
  })
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status}`)
  return res
}

type Execution = {
  id: string
  displayName?: string
  providerId?: string
  requirement: string
  level: number
  authenticationConfig?: string
}

// tofu/keycloak (platform PR #171) binds its own "arcforge browser" flow: a
// copy of the built-in browser flow where the second step offers the
// one-time code, a passkey and a recovery code, each as an alternative. The
// second step starts with a credential check (passkey not used), so a passkey
// sign-in skips it. A realm import cannot copy a built-in flow, so the test
// makes the same flow through the admin API and binds it.
export async function useArcforgeBrowserFlow() {
  const name = 'arcforge browser'
  const flows = (await (await admin('/authentication/flows')).json()) as {
    alias: string
  }[]
  if (!flows.some((f) => f.alias === name)) {
    await admin('/authentication/flows/browser/copy', {
      method: 'POST',
      body: JSON.stringify({ newName: name }),
    })
  }
  const path = `/authentication/flows/${encodeURIComponent(name)}/executions`
  const all = (await (await admin(path)).json()) as Execution[]
  const second = [
    'auth-otp-form',
    'webauthn-authenticator',
    'auth-recovery-authn-code-form',
  ]
  // Only the copied built-in steps: the sign-in rule steps that
  // useSigninRules adds after them keep their own requirements.
  const rules = all.findIndex((e) => e.displayName === 'arcforge browser second step rule')
  const own = rules < 0 ? all : all.slice(0, rules)
  for (const e of own.filter((e) => second.includes(e.providerId ?? ''))) {
    if (e.requirement === 'ALTERNATIVE') continue
    await admin(path, {
      method: 'PUT',
      body: JSON.stringify({ ...e, requirement: 'ALTERNATIVE' }),
    })
  }
  // tofu/keycloak drops the built-in organization step: it would make the
  // sign-in two pages as soon as one account exists.
  const org = all.find(
    (e) => e.level === 0 && /organization/i.test(e.displayName ?? '')
  )
  if (org) await admin(`/authentication/executions/${org.id}`, { method: 'DELETE' })
  const at = all.findIndex((e) => e.providerId === 'conditional-credential')
  const check = all[at]
  if (!check?.authenticationConfig)
    throw new Error('second step has no credential check')
  await admin(`/authentication/config/${check.authenticationConfig}`, {
    method: 'PUT',
    body: JSON.stringify({
      alias: 'arcforge-not-passkey',
      config: { credentials: 'webauthn-passwordless', included: 'false' },
    }),
  })
  await admin('', { method: 'PUT', body: JSON.stringify({ browserFlow: name }) })
}

// The account sign-in rule of tofu/keycloak (signin-rules.tf): two realm
// roles that a person gets from a group (Arc Forge staff, ClawRouter admins)
// or from their account Owner's choice in the console.
// - signin-second-step: a second step every time; a person with none is
//   made to set up a code app. A passkey sign-in counts.
// - signin-security-key: a security key every time, also after a passkey.
// The person's own optional second step is skipped for both roles, so no
// one is asked twice. Each step names its method for the amr claim.
// Run after useArcforgeBrowserFlow.
export const SECOND_STEP_ROLE = 'signin-second-step'
export const SECURITY_KEY_ROLE = 'signin-security-key'
export const AMR = 'default.reference.value'
// How long a step counts in the amr claim: the realm's longest session (10
// hours). With no age, Keycloak 26.8.1 drops a step done more than a moment
// before the token (proved), so the claim came out empty.
export const AMR_AGE = { 'default.reference.maxAge': '36000' }

async function flowExecutions(flow: string) {
  return (await (
    await admin(`/authentication/flows/${encodeURIComponent(flow)}/executions`)
  ).json()) as (Execution & { index: number; flowId?: string; authenticationFlow?: boolean })[]
}
export async function addExecution(
  flow: string,
  provider: string,
  requirement: string,
  config?: [string, Record<string, string>]
) {
  const path = `/authentication/flows/${encodeURIComponent(flow)}/executions`
  const res = await admin(`${path}/execution`, { method: 'POST', body: JSON.stringify({ provider }) })
  const id = res.headers.get('location')?.split('/').pop() as string
  if (config) await configure(id, config[0], config[1])
  const e = (await flowExecutions(flow)).find((x) => x.id === id) as Execution
  await admin(path, { method: 'PUT', body: JSON.stringify({ ...e, requirement }) })
  return id
}
export async function addSubflow(parent: string, alias: string, requirement = 'CONDITIONAL') {
  const path = `/authentication/flows/${encodeURIComponent(parent)}/executions`
  await admin(`${path}/flow`, {
    method: 'POST',
    body: JSON.stringify({ alias, type: 'basic-flow', provider: 'basic-flow', description: alias }),
  })
  const e = (await flowExecutions(parent)).find((x) => x.displayName === alias) as Execution
  await admin(path, { method: 'PUT', body: JSON.stringify({ ...e, requirement }) })
}
async function configure(id: string, alias: string, config: Record<string, string>) {
  await admin(`/authentication/executions/${id}/config`, {
    method: 'POST',
    body: JSON.stringify({ alias, config }),
  })
}
export async function roleCondition(flow: string, role: string, negate: boolean, alias: string) {
  return addExecution(flow, 'conditional-user-role', 'REQUIRED', [alias, { condUserRole: role, negate: String(negate) }])
}
async function toTop(id: string, times: number) {
  for (let i = 0; i < times; i++)
    await admin(`/authentication/executions/${id}/raise-priority`, { method: 'POST' })
}

export async function useSigninRules() {
  const roles = (await (await admin('/roles')).json()) as { name: string }[]
  for (const name of [SECOND_STEP_ROLE, SECURITY_KEY_ROLE])
    if (!roles.some((r) => r.name === name))
      await admin('/roles', { method: 'POST', body: JSON.stringify({ name }) })
  const forms = 'arcforge browser forms'
  if ((await flowExecutions(forms)).some((e) => e.displayName === 'arcforge browser security key rule')) return
  const all = await flowExecutions(forms)
  const optional = all.find((e) => e.level === 0 && e.authenticationFlow && e.requirement === 'CONDITIONAL')
  if (!optional) throw new Error('no optional second step')
  const opt = optional.displayName as string
  // The person's own second step: not for people a rule covers.
  for (const [role, alias] of [[SECOND_STEP_ROLE, 'arcforge-optional-not-rule'], [SECURITY_KEY_ROLE, 'arcforge-optional-not-key']]) {
    const id = await roleCondition(opt, role, true, alias)
    await toTop(id, 3)
  }
  const pwd = all.find((e) => e.providerId === 'auth-username-password-form') as Execution
  await configure(pwd.id, 'arcforge-amr-pwd', { [AMR]: 'pwd', ...AMR_AGE })
  for (const e of await flowExecutions(opt)) {
    if (e.providerId === 'auth-otp-form') await configure(e.id, 'arcforge-amr-otp', { [AMR]: 'otp', ...AMR_AGE })
    if (e.providerId === 'webauthn-authenticator') await configure(e.id, 'arcforge-amr-hwk', { [AMR]: 'hwk', ...AMR_AGE })
  }
  // Second step required. A person who has one uses it; a person with none
  // must set up a code app (a REQUIRED code form that is not set up adds
  // the CONFIGURE_TOTP action). The person's own step comes first, so the
  // set-up runs only when no second step was used.
  const rule = 'arcforge browser second step rule'
  await addSubflow(forms, rule)
  await roleCondition(rule, SECOND_STEP_ROLE, false, 'arcforge-rule-second-step')
  await roleCondition(rule, SECURITY_KEY_ROLE, true, 'arcforge-rule-not-key')
  await addExecution(rule, 'conditional-credential', 'REQUIRED', ['arcforge-rule-not-passkey', { credentials: 'webauthn-passwordless', included: 'false' }])
  const has = 'arcforge browser second step rule set up'
  await addSubflow(rule, has)
  await addExecution(has, 'conditional-user-configured', 'REQUIRED')
  await addExecution(has, 'auth-otp-form', 'ALTERNATIVE', ['arcforge-amr-rule-otp', { [AMR]: 'otp', ...AMR_AGE }])
  await addExecution(has, 'webauthn-authenticator', 'ALTERNATIVE', ['arcforge-amr-rule-hwk', { [AMR]: 'hwk', ...AMR_AGE }])
  await addExecution(has, 'auth-recovery-authn-code-form', 'ALTERNATIVE')
  const none = 'arcforge browser second step rule none yet'
  await addSubflow(rule, none)
  // "No second step used yet" (Keycloak's sub-flow-executed condition would
  // also work, but with it the amr claim comes out empty: 26.8.1, proved).
  await addExecution(none, 'conditional-credential', 'REQUIRED', ['arcforge-rule-none-yet', { credentials: 'otp##webauthn##recovery-authn-codes', included: 'false' }])
  await addExecution(none, 'auth-otp-form', 'REQUIRED', ['arcforge-amr-rule-new-otp', { [AMR]: 'otp', ...AMR_AGE }])
  // Security key required.
  const key = 'arcforge browser security key rule'
  await addSubflow(forms, key)
  await roleCondition(key, SECURITY_KEY_ROLE, false, 'arcforge-rule-security-key')
  await addExecution(key, 'webauthn-authenticator', 'REQUIRED', ['arcforge-amr-key-hwk', { [AMR]: 'hwk', ...AMR_AGE }])
  // The amr claim on the console client, as tofu/keycloak puts it on the
  // cloudflare-access client.
  const [client] = (await (await admin('/clients?clientId=console')).json()) as { id: string }[]
  await admin(`/clients/${client.id}/protocol-mappers/models`, {
    method: 'POST',
    body: JSON.stringify({
      name: 'amr', protocol: 'openid-connect', protocolMapper: 'oidc-amr-mapper',
      config: { 'id.token.claim': 'true', 'access.token.claim': 'true' },
    }),
  })
}

// Give a person a realm role, as a group or the console does.
export async function grantRole(username: string, role: string) {
  const [user] = (await (await admin(`/users?exact=true&username=${username}`)).json()) as { id: string }[]
  const r = await (await admin(`/roles/${role}`)).json()
  await admin(`/users/${user.id}/role-mappings/realm`, { method: 'POST', body: JSON.stringify([r]) })
}

// The amr claim of the sign-in that just ended on the console: trade the
// code for tokens, as the console does (PKCE verifier of the fixed
// challenge in signInUrl: SHA-256 of this verifier).
export async function amr(page: Page) {
  const code = new URL(page.url()).searchParams.get('code') as string
  const res = await fetch(`${KC}/realms/arcforge/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: 'console', code, redirect_uri: CONSOLE,
      code_verifier: 'dBjftJeZ4CVP-mJ92K9iuWrc-yjSN2ze82A2e4aaH4M',
    }),
  })
  if (!res.ok) throw new Error(`token: ${res.status} ${await res.text()}`)
  const { id_token } = (await res.json()) as { id_token: string }
  return (JSON.parse(Buffer.from(id_token.split('.')[1], 'base64url').toString()).amr ?? []) as string[]
}

// Self sign-up as tofu/keycloak sets it when self_registration_enabled is
// true: registration on, email as the username, the email check on. Also
// the user profile rule of tofu/keycloak/profile.tf (email and username
// editable by admins only, no required name), to prove sign-up still takes
// the typed email.
// Returns a function that puts the realm back as realm-arcforge.json has it.
export async function useSelfSignUp() {
  const realm = (await (await admin('')).json()) as Record<string, unknown>
  const profile = (await (await admin('/users/profile')).json()) as {
    attributes: {
      name: string
      permissions?: { edit: string[] }
      required?: unknown
    }[]
  }
  const before = {
    registrationAllowed: realm.registrationAllowed,
    registrationEmailAsUsername: realm.registrationEmailAsUsername,
    verifyEmail: realm.verifyEmail,
  }
  const adminOnly = structuredClone(profile)
  for (const a of adminOnly.attributes) {
    if (['email', 'username'].includes(a.name) && a.permissions)
      a.permissions.edit = ['admin']
    // As tofu/keycloak profile.tf: the name is never required.
    if (['firstName', 'lastName'].includes(a.name)) delete a.required
  }
  await admin('/users/profile', {
    method: 'PUT',
    body: JSON.stringify(adminOnly),
  })
  await admin('', {
    method: 'PUT',
    body: JSON.stringify({
      registrationAllowed: true,
      registrationEmailAsUsername: true,
      verifyEmail: true,
    }),
  })
  return async () => {
    await admin('', { method: 'PUT', body: JSON.stringify(before) })
    await admin('/users/profile', {
      method: 'PUT',
      body: JSON.stringify(profile),
    })
  }
}

export type TestUser = { username: string; password: string }

// A new person for each test, as Arc Forge makes them: no self sign-up.
export async function createUser(
  requiredActions: string[],
  { emailVerified = true } = {}
): Promise<TestUser> {
  const username = `e2e-${randomUUID().slice(0, 8)}`
  const password = `pw-${randomUUID()}`
  const res = await admin('/users', {
    method: 'POST',
    body: JSON.stringify({
      username,
      email: `${username}@example.test`,
      emailVerified,
      firstName: 'Test',
      lastName: 'Person',
      enabled: true,
      requiredActions,
      credentials: [{ type: 'password', value: password, temporary: false }],
    }),
  })
  // Keycloak adds the realm's default actions to a new person. Set exactly
  // the actions this test asks for.
  const id = res.headers.get('location')?.split('/').pop()
  await admin(`/users/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ requiredActions }),
  })
  return { username, password }
}

// The person's credentials of one type (for example webauthn-passwordless).
export async function credentials(username: string, type: string) {
  const [user] = (await (
    await admin(`/users?exact=true&username=${username}`)
  ).json()) as { id: string }[]
  const all = (await (
    await admin(`/users/${user.id}/credentials`)
  ).json()) as { type: string; userLabel?: string }[]
  return all.filter((c) => c.type === type)
}

// Remove the person's credentials of one type, as Delete on the account
// page does.
export async function removeCredentials(username: string, type: string) {
  const [user] = (await (
    await admin(`/users?exact=true&username=${username}`)
  ).json()) as { id: string }[]
  const all = (await (
    await admin(`/users/${user.id}/credentials`)
  ).json()) as { id: string; type: string }[]
  for (const c of all.filter((c) => c.type === type))
    await admin(`/users/${user.id}/credentials/${c.id}`, { method: 'DELETE' })
}

// The console's sign-in request, as the console client in tofu/keycloak
// makes it (authorisation code with PKCE). kcAction asks Keycloak for one
// account step after sign-in, as an app does (application-initiated action).
export function signInUrl(kcAction?: string) {
  const q = new URLSearchParams({
    client_id: 'console',
    response_type: 'code',
    scope: 'openid',
    redirect_uri: CONSOLE,
    code_challenge: 'yiRpcQTAFyQmbEjONRA-TqSmnsbWOI0h7_kSJ1Nf1B8',
    code_challenge_method: 'S256',
  })
  if (kcAction) q.set('kc_action', kcAction)
  return `${KC}/realms/arcforge/protocol/openid-connect/auth?${q}`
}

// The sign-in ended on the console with a one-time code and no error:
// proof that Keycloak signed the person in for the console client, not only
// that the demo page loaded.
export async function expectConsole(page: Page) {
  await page.waitForURL((u) => u.href.startsWith(CONSOLE))
  // The console lands on Home, which greets the person.
  await expect(
    page.getByRole('heading', { name: /^Good (morning|afternoon|evening)/ })
  ).toBeVisible()
  const params = new URL(page.url()).searchParams
  expect(params.get('error')).toBeNull()
  expect(params.get('code')).toBeTruthy()
}

export async function password(
  page: Page,
  username: string,
  pw: string,
  kcAction?: string
) {
  await page.goto(signInUrl(kcAction))
  await expect(
    page.getByRole('heading', { name: 'Sign in', exact: true })
  ).toBeVisible()
  await page.getByLabel('Username or email').fill(username)
  await page.getByLabel('Password', { exact: true }).fill(pw)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

// A new browser with no cookies: the person has signed out.
export async function freshPage(browser: Browser) {
  const context = await browser.newContext(test.info().project.use)
  return context.newPage()
}

// A person who finished first sign-in with a one-time code. Returns the
// app's setup key.
export async function withCode(page: Page, user: TestUser) {
  await password(page, user.username, user.password)
  await page.getByText("Can't scan? Use a setup key").click()
  const key = (await page.locator('#kc-totp-secret-key').innerText()).trim()
  await page.getByLabel('Code from the app').fill(await nextCode(key))
  await page.getByRole('button', { name: 'Verify' }).click()
  await expectConsole(page)
  return key
}

// Keycloak refuses a code twice and accepts the one before and after the
// current one. Each step takes the current code or the next one, if not
// used yet, and else waits for the next 30 seconds. Never the code before:
// when the clock passes a 30-second line while the page sends it, that code
// is two windows old and Keycloak refuses it (main 7d15fdf, the reset test's
// third code).
const used = new Set<string>()
export async function nextCode(key: string) {
  for (;;) {
    for (const k of [0, 1]) {
      const code = totp(key, Date.now() + k * 30_000)
      if (!used.has(`${key}:${code}`)) {
        used.add(`${key}:${code}`)
        return code
      }
    }
    await new Promise((r) => setTimeout(r, 2_000))
  }
}

// A normal sign-in with the password and the code app, optionally with an
// account step the app asks for.
export async function codeSignIn(
  page: Page,
  user: TestUser,
  key: string,
  kcAction?: string
) {
  await password(page, user.username, user.password, kcAction)
  await page
    .getByLabel('Code from your authenticator app')
    .fill(await nextCode(key))
  // The code page sends itself on the last digit.
}

function base32(s: string) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of s.replace(/[\s=]/g, '').toUpperCase())
    bits += abc.indexOf(c).toString(2).padStart(5, '0')
  const out: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8)
    out.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(out)
}

// RFC 6238 code, as an authenticator app makes it from the setup key.
export function totp(key: string, now = Date.now()) {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)))
  const h = createHmac('sha1', base32(key)).update(counter).digest()
  const o = h[19] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

// tofu/keycloak binds its own "arcforge reset credentials" flow: the email
// link, then the person's second step (one-time code, passkey or recovery
// code), then a new password. Keycloak's built-in reset flow instead removes
// the one-time code and asks for a new one, so the email alone would replace
// both factors. A realm import cannot copy a built-in flow, so the test makes
// the same flow through the admin API and binds it.
export async function useArcforgeResetFlow() {
  const name = 'arcforge reset credentials'
  const second = 'arcforge reset credentials second step'
  const flows = (await (await admin('/authentication/flows')).json()) as {
    alias: string
  }[]
  if (!flows.some((f) => f.alias === name)) {
    await admin('/authentication/flows', {
      method: 'POST',
      body: JSON.stringify({
        alias: name,
        providerId: 'basic-flow',
        topLevel: true,
        builtIn: false,
      }),
    })
    const add = (flow: string, provider: string) =>
      admin(
        `/authentication/flows/${encodeURIComponent(flow)}/executions/execution`,
        { method: 'POST', body: JSON.stringify({ provider }) }
      )
    await add(name, 'reset-credentials-choose-user')
    await add(name, 'reset-credential-email')
    await admin(
      `/authentication/flows/${encodeURIComponent(name)}/executions/flow`,
      {
        method: 'POST',
        body: JSON.stringify({ alias: second, type: 'basic-flow' }),
      }
    )
    await add(second, 'conditional-user-configured')
    await add(second, 'auth-otp-form')
    await add(second, 'webauthn-authenticator-passwordless')
    await add(second, 'auth-recovery-authn-code-form')
    await add(name, 'reset-password')
  }
  const path = `/authentication/flows/${encodeURIComponent(name)}/executions`
  const all = (await (await admin(path)).json()) as (Execution & {
    displayName?: string
  })[]
  for (const e of all) {
    const want =
      e.displayName === second
        ? 'CONDITIONAL'
        : e.level === 1 && e.providerId !== 'conditional-user-configured'
          ? 'ALTERNATIVE'
          : 'REQUIRED'
    if (e.requirement === want) continue
    await admin(path, {
      method: 'PUT',
      body: JSON.stringify({ ...e, requirement: want }),
    })
  }
  await admin('', {
    method: 'PUT',
    body: JSON.stringify({ resetCredentialsFlow: name }),
  })
}

// The newest email Keycloak sent to this person, from the test's mail
// catcher (Mailpit, see e2e/README.md).
export const MAIL = process.env.MAIL_URL ?? 'http://localhost:8025'

// The newest email to this address that holds an action link.
export async function lastMail(to: string) {
  for (let i = 0; i < 20; i++) {
    const q = encodeURIComponent(`to:${to}`)
    const found = (await (
      await fetch(`${MAIL}/api/v1/search?query=${q}`)
    ).json()) as { messages: { ID: string }[] }
    if (found.messages.length) {
      const m = (await (
        await fetch(`${MAIL}/api/v1/message/${found.messages[0].ID}`)
      ).json()) as { Subject: string; Text: string; HTML: string }
      // An invite to a new address links to sign-up (registrations).
      const link = m.Text.match(
        /https?:\/\/\S+\/(action-token|openid-connect\/registrations)\?\S+/
      )?.[0]
      if (link) return { ...m, link }
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`no email with a link to ${to}`)
}

export async function lastMailLink(to: string) {
  return (await lastMail(to)).link
}
