import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { SECRET, id, useConsoleAccounts } from './accounts'
import {
  KC,
  SECOND_STEP_ROLE,
  SECURITY_KEY_ROLE,
  admin,
  createUser,
  freshPage,
  useArcforgeBrowserFlow,
} from './keycloak'

// Customer accounts on the real Keycloak (tofu/keycloak
// accounts.tf). Set-up copies that file through the admin API: the
// console-accounts machine key with manage-organizations, the fine-grained
// user scopes view, manage-group-membership and map-roles, and map-role on
// the two sign-in rule roles only. The tests prove
// what the key can do and, more important, what it cannot do. A second test
// proves the claim shape Cloudflare Access gets with organization:*.

async function machine() {
  const res = await fetch(`${KC}/realms/arcforge/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: 'console-accounts',
      client_secret: SECRET,
    }),
  })
  expect(res.ok).toBe(true)
  const token = ((await res.json()) as { access_token: string }).access_token
  return async (method: string, path: string, body?: unknown) =>
    (
      await fetch(`${KC}/admin/realms/arcforge${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    ).status
}

async function userId(username: string) {
  return (await id(`/users?exact=true&username=${username}`, 'username', username))!
}

// A new account as the console makes it: an Organization with no domain,
// its alias the account ID.
async function account(name: string) {
  const alias = `c${randomUUID().replace(/[^a-hjkmnp-tv-z0-9]/g, '').slice(0, 5)}`
  const res = await admin('/organizations', {
    method: 'POST',
    body: JSON.stringify({ name: `${name} ${alias}`, alias, enabled: true }),
  })
  return { alias, id: res.headers.get('location')!.split('/').pop()! }
}

test.beforeAll(async () => {
  await useArcforgeBrowserFlow()
  await useConsoleAccounts()
})

test('the console key manages account groups and nothing else', async () => {
  test.skip(test.info().project.name !== 'desktop', 'no page: one run is enough')
  const call = await machine()
  const owner = await userId((await createUser([])).username)
  const outsider = await userId((await createUser([])).username)
  const org = await account('Acme')

  await test.step('makes the account groups', async () => {
    for (const name of ['owners', 'admins', 'boxes'])
      expect(await call('POST', `/organizations/${org.id}/groups`, { name })).toBe(201)
  })
  const groups = (await (await admin(`/organizations/${org.id}/groups`)).json()) as {
    id: string
    name: string
  }[]
  const owners = groups.find((g) => g.name === 'owners')!.id

  await test.step('sets and reads roles of a member', async () => {
    // Members join by an accepted invite. The test adds one as an admin.
    await admin(`/organizations/${org.id}/members`, { method: 'POST', body: JSON.stringify(owner) })
    expect(await call('GET', `/organizations/${org.id}/members`)).toBe(200)
    expect(await call('PUT', `/organizations/${org.id}/groups/${owners}/members/${owner}`)).toBe(204)
    expect(await call('GET', `/organizations/${org.id}/groups/${owners}/members`)).toBe(200)
    expect(await call('GET', `/organizations/${org.id}/members/${owner}/groups`)).toBe(200)
    expect(await call('GET', `/organizations/members/${owner}/organizations`)).toBe(200)
  })

  await test.step('refuses a person who is not a member', async () => {
    expect(await call('PUT', `/organizations/${org.id}/groups/${owners}/members/${outsider}`)).toBe(400)
  })

  await test.step('cannot touch a person, a realm group or a client', async () => {
    const staff = await admin('/groups', { method: 'POST', body: JSON.stringify({ name: `staff-${randomUUID().slice(0, 6)}` }) })
    const realmGroup = staff.headers.get('location')!.split('/').pop()!
    expect(await call('PUT', `/users/${owner}/groups/${realmGroup}`)).toBe(403)
    expect(
      await call('PUT', `/users/${outsider}/reset-password`, { type: 'password', value: `pw-${randomUUID()}`, temporary: false })
    ).toBe(403)
    expect(await call('PUT', `/users/${outsider}`, { email: 'taken@example.test' })).toBe(403)
    expect(await call('PUT', `/users/${owner}/execute-actions-email`, ['UPDATE_PASSWORD'])).toBe(403)
    expect(await call('GET', '/clients')).toBe(403)
  })

  await test.step('gives and takes a sign-in rule role, and no other role', async () => {
    const roles = (await (await admin('/roles')).json()) as { id: string; name: string }[]
    const role = (name: string) => roles.filter((r) => r.name === name)
    const mappings = `/users/${owner}/role-mappings/realm`
    expect(await call('POST', mappings, role(SECOND_STEP_ROLE))).toBe(204)
    expect(await call('DELETE', mappings, role(SECOND_STEP_ROLE))).toBe(204)
    expect(await call('POST', mappings, role(SECURITY_KEY_ROLE))).toBe(204)
    expect(await call('DELETE', mappings, role(SECURITY_KEY_ROLE))).toBe(204)
    expect(await call('POST', mappings, role('offline_access'))).toBe(403)
    expect(await call('POST', mappings, role('uma_authorization'))).toBe(403)
    const rm = await id('/clients?clientId=realm-management', 'clientId', 'realm-management')
    const realmAdmin = await (await admin(`/clients/${rm}/roles/realm-admin`)).json()
    expect(await call('POST', `/users/${owner}/role-mappings/clients/${rm}`, [realmAdmin])).toBe(403)
    expect(await call('POST', '/roles', { name: `x-${randomUUID().slice(0, 6)}` })).toBe(403)
  })
})

test('one sign-in carries every account as a flat claim', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop', 'claims do not change with the screen')
  const back = 'http://localhost:4173/'
  const user = await createUser([])
  const uid = await userId(user.username)
  const a = await account('First')
  const b = await account('Second')
  for (const org of [a, b])
    await admin(`/organizations/${org.id}/members`, { method: 'POST', body: JSON.stringify(uid) })

  // cloudflare-access as tofu/keycloak makes it: organization as a default
  // scope, no optional scopes, and the uid mapper.
  if (!(await id('/clients?clientId=cloudflare-access', 'clientId', 'cloudflare-access'))) {
    await admin('/clients', {
      method: 'POST',
      body: JSON.stringify({
        clientId: 'cloudflare-access',
        publicClient: false,
        secret: SECRET,
        standardFlowEnabled: true,
        directAccessGrantsEnabled: false,
        fullScopeAllowed: false,
        redirectUris: [back],
        attributes: { 'pkce.code.challenge.method': 'S256' },
        defaultClientScopes: ['basic', 'profile', 'email', 'organization'],
        optionalClientScopes: [],
        protocolMappers: [
          {
            name: 'uid',
            protocol: 'openid-connect',
            protocolMapper: 'oidc-usermodel-property-mapper',
            config: {
              'user.attribute': 'id',
              'claim.name': 'uid',
              'jsonType.label': 'String',
              'id.token.claim': 'true',
              'access.token.claim': 'true',
              'userinfo.token.claim': 'true',
            },
          },
        ],
      }),
    })
  }

  const page = await freshPage(browser)
  const verifier = randomBytes(32).toString('base64url')
  const auth = new URL(`${KC}/realms/arcforge/protocol/openid-connect/auth`)
  auth.search = new URLSearchParams({
    client_id: 'cloudflare-access',
    response_type: 'code',
    redirect_uri: back,
    // The same scopes as the Access login method in tofu/keycloak main.tf.
    scope: 'openid email profile organization:*',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString()
  const landed = page.waitForURL((u) => u.href.startsWith(back) && u.searchParams.has('code'))
  await page.goto(auth.href)
  // With organizations on, Keycloak may ask for the name first.
  await page.getByLabel('Username or email').fill(user.username)
  const pw = page.getByLabel('Password', { exact: true })
  if (!(await pw.isVisible()))
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await pw.fill(user.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  // No "choose an organisation" page in between.
  await landed
  const code = new URL(page.url()).searchParams.get('code')!
  const res = await fetch(`${KC}/realms/arcforge/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: 'cloudflare-access',
      client_secret: SECRET,
      code,
      redirect_uri: back,
      code_verifier: verifier,
    }),
  })
  expect(res.ok).toBe(true)
  const token = ((await res.json()) as { id_token: string }).id_token
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
  expect(claims.uid).toBe(uid)
  // Flat: account IDs only, never names, attributes or groups.
  expect([...claims.organization].sort()).toEqual([a.alias, b.alias].sort())
})
