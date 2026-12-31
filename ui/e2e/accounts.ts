import { SECOND_STEP_ROLE, SECURITY_KEY_ROLE, admin } from './keycloak'

// tofu/keycloak accounts.tf, made by hand through the admin API for the
// account tests (accounts.spec.ts, accounts-directory.spec.ts).
export const SECRET = 'local-test-only-console-accounts'

export async function id(path: string, field: string, value: string) {
  const all = (await (await admin(path)).json()) as Record<string, string>[]
  return all.find((x) => x[field] === value)?.id
}

// accounts.tf, by hand: the client, its one realm role, its fine-grained
// Users permission, and map-role on the two sign-in rule roles only.
export async function useConsoleAccounts() {
  if (!(await id('/clients?clientId=console-accounts', 'clientId', 'console-accounts'))) {
    await admin('/clients', {
      method: 'POST',
      body: JSON.stringify({
        clientId: 'console-accounts',
        publicClient: false,
        secret: SECRET,
        serviceAccountsEnabled: true,
        standardFlowEnabled: false,
        implicitFlowEnabled: false,
        directAccessGrantsEnabled: false,
      }),
    })
  }
  const client = await id('/clients?clientId=console-accounts', 'clientId', 'console-accounts')
  const rm = await id('/clients?clientId=realm-management', 'clientId', 'realm-management')
  const sa = (await (await admin(`/clients/${client}/service-account-user`)).json()) as { id: string }
  const role = await (await admin(`/clients/${rm}/roles/manage-organizations`)).json()
  await admin(`/users/${sa.id}/role-mappings/clients/${rm}`, {
    method: 'POST',
    body: JSON.stringify([role]),
  })
  const ap = await id('/clients?clientId=admin-permissions', 'clientId', 'admin-permissions')
  const base = `/clients/${ap}/authz/resource-server`
  let policy = await id(`${base}/policy?name=console-accounts%20client`, 'name', 'console-accounts client')
  if (!policy) {
    policy = ((await (
      await admin(`${base}/policy/client`, {
        method: 'POST',
        body: JSON.stringify({ name: 'console-accounts client', clients: [client], logic: 'POSITIVE' }),
      })
    ).json()) as { id: string }).id
  }
  if (!(await id(`${base}/permission?name=console-accounts%20users`, 'name', 'console-accounts users'))) {
    await admin(`${base}/permission/scope`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'console-accounts users',
        resourceType: 'Users',
        scopes: ['view', 'manage-group-membership', 'map-roles'],
        policies: [policy],
        decisionStrategy: 'UNANIMOUS',
      }),
    })
  }
  // The two sign-in rule roles (signin-rules.tf), and map-role on them only.
  const roles = (await (await admin('/roles')).json()) as { id: string; name: string }[]
  for (const name of [SECOND_STEP_ROLE, SECURITY_KEY_ROLE])
    if (!roles.some((r) => r.name === name))
      await admin('/roles', { method: 'POST', body: JSON.stringify({ name }) })
  const rule = (name: string) => id('/roles', 'name', name)
  if (!(await id(`${base}/permission?name=console-accounts%20sign-in%20rules`, 'name', 'console-accounts sign-in rules'))) {
    await admin(`${base}/permission/scope`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'console-accounts sign-in rules',
        resourceType: 'Roles',
        resources: [await rule(SECOND_STEP_ROLE), await rule(SECURITY_KEY_ROLE)],
        scopes: ['map-role'],
        policies: [policy],
        decisionStrategy: 'UNANIMOUS',
      }),
    })
  }
}

