import { expect, test } from '@playwright/test'
import { KeycloakDirectory } from '../worker/keycloak'
import { SECRET, useConsoleAccounts } from './accounts'
import {
  KC,
  SECOND_STEP_ROLE,
  SECURITY_KEY_ROLE,
  admin,
  createUser,
  freshPage,
  lastMail,
  lastMailLink,
  useArcforgeBrowserFlow,
} from './keycloak'

// The console Worker's AccountsDirectory (worker/keycloak.ts) against the
// real Keycloak, with the console-accounts key that accounts.spec.ts sets up
// as tofu/keycloak makes it. No Access here: the test calls Keycloak
// directly, so the Access service token headers are dummies.

function directory() {
  return new KeycloakDirectory({
    KEYCLOAK_ADMIN_ORIGIN: KC,
    KEYCLOAK_ISSUER: `${KC}/realms/arcforge`,
    KEYCLOAK_CLIENT_ID: 'console-accounts',
    KEYCLOAK_CLIENT_SECRET: SECRET,
    KEYCLOAK_ACCESS_CLIENT_ID: 'unused-in-test',
    KEYCLOAK_ACCESS_CLIENT_SECRET: 'unused-in-test',
    CONSOLE_ORIGIN: 'http://localhost:4173/',
  })
}

// The person's two sign-in rule roles, read as the admin.
async function ruleRoles(uid: string) {
  const all = (await (
    await admin(`/users/${uid}/role-mappings/realm`)
  ).json()) as { name: string }[]
  return all
    .map((r) => r.name)
    .filter((n) => n === SECOND_STEP_ROLE || n === SECURITY_KEY_ROLE)
}

async function uidOf(username: string) {
  const [u] = (await (
    await admin(`/users?exact=true&username=${username}`)
  ).json()) as { id: string }[]
  return u.id
}

// The invite email link, then the explicit acceptance action. The link itself
// proves the email; Keycloak adds the member.
async function accept(page: import('@playwright/test').Page, link: string, account: { id: string; name: string }) {
  await page.goto(link)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    `Join ${account.name}`
  )
  await expect(page.locator('body')).not.toContainText(`(${account.id})`)
  await page.getByRole('link', { name: 'Accept invitation' }).click()
  await page.waitForURL((u) => !u.href.includes('action-token'))
}

test.beforeAll(async () => {
  await useArcforgeBrowserFlow()
  await useConsoleAccounts()
})

test('a new account, its Owner, an Admin and a box user', async ({
  browser,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'one run is enough')
  const dir = directory()
  const owner = await createUser([])
  const ownerId = await uidOf(owner.username)

  const made = await test.step('make the account; a repeat returns it', async () => {
    const first = await dir.createAccount(ownerId, 'Acme', { email: `${owner.username}@example.test` })
    expect(first.pending).toBe(true)
    // A second press sends the same invite again; the newest link works.
    expect(first.id).toMatch(/^c[0-9a-hjkmnp-tv-z]{5}$/)
    const again = await dir.createAccount(ownerId, 'Acme', { email: `${owner.username}@example.test` })
    expect(again.id).toBe(first.id)
    expect(await dir.roleOf(first.id, ownerId)).toBeNull()
    return first
  })

  await test.step('the creator confirms by email and becomes the Owner', async () => {
    const page = await freshPage(browser)
    await accept(page, await lastMailLink(`${owner.username}@example.test`), made)
    expect(await dir.roleOf(made.id, ownerId)).toBe('owner')
    expect(await dir.accountsOf(ownerId)).toEqual([
      { id: made.id, name: made.name, role: 'owner' },
    ])
  })

  const teammate = await createUser([])
  const teammateId = await uidOf(teammate.username)

  await test.step('an open invite is listed, sent again and taken back', async () => {
    const someone = `nobody-${made.id}@example.test`
    await dir.invite(made.id, someone)
    // A second invite sends the open one again, never a second one.
    await dir.invite(made.id, someone)
    const open = (await dir.invitations(made.id)).filter((i) => i.email === someone)
    expect(open).toHaveLength(1)
    await dir.resendInvite(made.id, open[0].id)
    // Keycloak makes a new invite on a resend: list again before cancel.
    const now = (await dir.invitations(made.id)).filter((i) => i.email === someone)
    expect(now).toHaveLength(1)
    await dir.cancelInvite(made.id, now[0].id)
    expect((await dir.invitations(made.id)).map((i) => i.email)).not.toContain(someone)
  })

  await test.step('an invited person joins as a User', async () => {
    await dir.invite(made.id, `${teammate.username}@example.test`)
    // The Arc Forge invite email: the account name, and a link for a day.
    const mail = await lastMail(`${teammate.username}@example.test`)
    // Keycloak keeps organisation names unique with an " (<account ID>)"
    // tail. The customer never sees it (16 Nov 2026). The subject
    // comes from Keycloak's own name, so it names no account.
    expect(made.name).toBe('Acme')
    expect(mail.Subject).toBe('You are invited to an account on Arc Forge')
    for (const part of [mail.Subject, mail.Text, mail.HTML])
      expect(part).not.toContain(`(${made.id})`)
    expect(mail.Text).toContain(`join the "${made.name}" account on Arc Forge`)
    expect(mail.Text).toContain('report it to support@arcforge.test')
    expect(mail.HTML).toContain(`Join ${made.name}`)
    const page = await freshPage(browser)
    await accept(page, mail.link, made)
    expect(await dir.roleOf(made.id, teammateId)).toBe('member')
  })

  await test.step('roles change; the last Owner stays', async () => {
    await dir.setRole(made.id, teammateId, 'admin')
    expect(await dir.roleOf(made.id, teammateId)).toBe('admin')
    await expect(dir.setRole(made.id, ownerId, 'member')).rejects.toThrow(
      'an account keeps one Owner'
    )
    const members = await dir.members(made.id)
    expect(members.map((m) => [m.uid, m.role]).sort()).toEqual(
      [
        [ownerId, 'owner'],
        [teammateId, 'admin'],
      ].sort()
    )
    await dir.setRole(made.id, teammateId, 'member')
    expect(await dir.roleOf(made.id, teammateId)).toBe('member')
  })

  await test.step('box users: every member by default, raise, clear', async () => {
    const box = 'b0test'
    const levels = async () =>
      (await dir.boxUsers(made.id, box))
        .map((u) => [u.uid, u.level])
        .sort()
    // Every member opens every agent: the Owner administers, a User operates
    // (24 Nov 2026).
    const byDefault = [
      [ownerId, 'administer'],
      [teammateId, 'operate'],
    ].sort()
    expect(await levels()).toEqual(byDefault)
    expect(
      (await dir.boxUsers(made.id, box)).find((u) => u.uid === teammateId)
    ).toEqual({
      uid: teammateId,
      email: `${teammate.username}@example.test`,
      level: 'operate',
    })
    await dir.setBoxUser(made.id, box, teammateId, 'administer')
    expect(await levels()).toEqual(
      [
        [ownerId, 'administer'],
        [teammateId, 'administer'],
      ].sort()
    )
    // Clearing the extra level leaves the default.
    await dir.setBoxUser(made.id, box, teammateId, null)
    expect(await levels()).toEqual(byDefault)
  })

  await test.step("the Owner's sign-in rule reaches every member", async () => {
    expect(await dir.signinRule(made.id)).toBe('none')
    await dir.setSigninRule(made.id, 'second-step')
    expect(await dir.signinRule(made.id)).toBe('second-step')
    expect(await ruleRoles(ownerId)).toEqual([SECOND_STEP_ROLE])
    expect(await ruleRoles(teammateId)).toEqual([SECOND_STEP_ROLE])
    // A security key replaces the second step rule; it is never both.
    await dir.setSigninRule(made.id, 'security-key')
    expect(await ruleRoles(teammateId)).toEqual([SECURITY_KEY_ROLE])
    // The account keeps its name and its other attributes.
    expect(await dir.accountsOf(ownerId)).toEqual([
      { id: made.id, name: made.name, role: 'owner' },
    ])
    // A member who lost the role (here: by hand) gets it back at their
    // next visit, as a person who joined by an invite does.
    const [key] = (await (await admin('/roles')).json() as { id: string; name: string }[]).filter((r) => r.name === SECURITY_KEY_ROLE)
    await admin(`/users/${teammateId}/role-mappings/realm`, { method: 'DELETE', body: JSON.stringify([key]) })
    expect(await ruleRoles(teammateId)).toEqual([])
    await dir.accountsOf(teammateId)
    expect(await ruleRoles(teammateId)).toEqual([SECURITY_KEY_ROLE])
    // In two accounts, the strictest rule counts.
    const other = await dir.createAccount(teammateId, 'Other (Studio)', { email: `${teammate.username}@example.test` })
    await accept(await freshPage(browser), await lastMailLink(`${teammate.username}@example.test`), other)
    expect(await dir.roleOf(other.id, teammateId)).toBe('owner')
    await dir.setSigninRule(other.id, 'second-step')
    expect(await ruleRoles(teammateId)).toEqual([SECURITY_KEY_ROLE])
    await dir.setSigninRule(made.id, 'none')
    expect(await ruleRoles(ownerId)).toEqual([])
    expect(await ruleRoles(teammateId)).toEqual([SECOND_STEP_ROLE])
    await dir.setSigninRule(other.id, 'none')
    expect(await ruleRoles(teammateId)).toEqual([])
  })

  await test.step('an outsider is not a member of the account', async () => {
    const outsider = await uidOf((await createUser([])).username)
    expect(await dir.roleOf(made.id, outsider)).toBeNull()
    await expect(
      dir.setBoxUser(made.id, 'b0test', outsider, 'operate')
    ).rejects.toThrow('not a member')
  })
})
