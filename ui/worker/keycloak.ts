import { installation } from './installation'

// Customer accounts in Keycloak (platform#821). An account is an
// Organization: alias = account ID. Roles are the Organization's own groups
// /owners and /admins; a box's user list is /boxes/<box id>/operate and
// /boxes/<box id>/administer. The Worker reaches the admin API through the
// narrow route on KEYCLOAK_ADMIN_ORIGIN (tofu/keycloak-host admin-api.tf)
// with the console-accounts key (tofu/keycloak accounts.tf). That key can
// make accounts, groups and invites, read members and set their account
// groups. It cannot change a person's email, password or second step, and
// it cannot add or remove a member directly: Keycloak does that when an
// invite is accepted.
//
// The account sign-in rule (13 Nov 2026): the Owner picks one rule
// for the account, kept as the Organization attribute signin_rule. Keycloak
// enforces a rule only by a realm role on the person (tofu/keycloak
// signin-rules.tf; a role on an Organization group does not count). So the
// Worker gives each member the role of the strictest rule among all their
// accounts, on a second narrow path (users/<id>/role-mappings/realm), where
// the key can map these two roles and no other.

export type Role = 'owner' | 'admin' | 'member'
export type BoxLevel = 'operate' | 'administer'

export type SigninRule = 'none' | 'second-step' | 'security-key'
export const SIGNIN_RULES: readonly SigninRule[] = [
  'none',
  'second-step',
  'security-key',
]
// The realm roles of tofu/keycloak signin-rules.tf.
const RULE_ROLES: Record<Exclude<SigninRule, 'none'>, string> = {
  'second-step': 'signin-second-step',
  'security-key': 'signin-security-key',
}

export type Account = { id: string; name: string; role: Role }
export type Member = {
  uid: string
  email: string
  name: string
  role: Role
}
export type BoxUser = { uid: string; email: string; level: BoxLevel }
export type SupportGrant = {
  until: string | null
  granted_by: string
  reason: string
  at: string
}
export type Invitation = { id: string; email: string; sentAt?: string }
// An account as staff search shows it: no role, since staff are not members.
export type AccountRef = { id: string; name: string }
// An email search reads at most this many accounts (one call each).
export const EMAIL_SEARCH_LIMIT = 100

export interface AccountsDirectory {
  // The caller's live role in one account, or null when not a member.
  roleOf(accountId: string, uid: string): Promise<Role | null>
  // Whether the member is in one Organization group of the account, by
  // path without the leading slash ("staff/support"). False for a
  // non-member or a missing group.
  inGroup(accountId: string, uid: string, path: string): Promise<boolean>
  verifiedMemberInAnyGroup?(
    accountId: string,
    uid: string,
    paths: readonly string[]
  ): Promise<boolean>
  memberGroupPaths?(
    accountId: string,
    uid: string
  ): Promise<ReadonlySet<string>>
  // The members of one account group, and a change to it. The group is made
  // on the first add. Citadel uses them for the staff/support group.
  groupMemberIds(accountId: string, path: string): Promise<string[]>
  setInGroup(
    accountId: string,
    uid: string,
    path: string,
    on: boolean
  ): Promise<void>
  accountsOf(uid: string): Promise<Account[]>
  // A new name for the organisation (routes/account-name.ts).
  renameAccount?(accountId: string, name: string): Promise<void>
  // The person's name as they wrote it in Settings, General (Keycloak first
  // and last name), or null when not known.
  nameOf?(uid: string): Promise<{ first: string; last: string } | null>
  // The accounts a person is in, without roles and only read: for staff
  // looking at another person. accountsOf may heal an Owner and applies the
  // sign-in rule; this changes nothing.
  membershipsOf(uid: string): Promise<AccountRef[]>
  // Staff search (Citadel). Read only: unlike accountsOf, these change
  // nothing in Keycloak.
  account(accountId: string): Promise<AccountRef | null>
  accountsNamed(text: string): Promise<AccountRef[]>
  // complete is false when there were more accounts than
  // EMAIL_SEARCH_LIMIT to look in.
  accountsWithEmail(
    email: string
  ): Promise<{ accounts: AccountRef[]; complete: boolean }>
  // Makes the account and invites its creator, who becomes its Owner after
  // the email link. A repeat returns the same pending account.
  createAccount(
    uid: string,
    name: string,
    recipient: { email: string } | { orderId: string }
  ): Promise<{ id: string; name: string; pending: boolean }>
  // Staff adoption (routes/adoptions.ts): an account for a customer who
  // paid outside the console. It has no creator; it invites the email, and
  // the person who joins with that checked email becomes its Owner.
  createAccountFor(
    email: string,
    name: string
  ): Promise<{ id: string; name: string }>
  members(accountId: string): Promise<Member[]>
  setRole(accountId: string, uid: string, role: Role): Promise<void>
  invite(accountId: string, email: string): Promise<void>
  // Open invites: the people who have not taken their link yet.
  invitations(accountId: string): Promise<Invitation[]>
  cancelInvite(accountId: string, inviteId: string): Promise<void>
  resendInvite(accountId: string, inviteId: string): Promise<void>
  removeMember(accountId: string, uid: string): Promise<void>
  signinRule(accountId: string): Promise<SigninRule>
  // Owner only (the route checks). Saves the rule, then gives every member
  // the rule role that now applies to them.
  setSigninRule(accountId: string, rule: SigninRule): Promise<void>
  boxUsers(accountId: string, boxId: string): Promise<BoxUser[]>
  supportGrant(accountId: string, boxId: string): Promise<SupportGrant | null>
  setSupportGrant(
    accountId: string,
    boxId: string,
    grant: SupportGrant
  ): Promise<void>
  setBoxUser(
    accountId: string,
    boxId: string,
    uid: string,
    level: BoxLevel | null
  ): Promise<void>
  // Customer and standing support grants (support-grants.ts), as stored
  // lines: on the box group for a box, on the Organization when boxId is
  // null. Each line is at most 255 characters.
  supportGrants(accountId: string, boxId: string | null): Promise<string[]>
  setSupportGrants(
    accountId: string,
    boxId: string | null,
    values: string[]
  ): Promise<void>
}

export interface KeycloakEnv {
  KEYCLOAK_ADMIN_ORIGIN?: string
  KEYCLOAK_ISSUER?: string
  KEYCLOAK_CLIENT_ID?: string
  KEYCLOAK_CLIENT_SECRET?: string
  KEYCLOAK_ACCESS_CLIENT_ID?: string
  KEYCLOAK_ACCESS_CLIENT_SECRET?: string
  CONSOLE_ORIGIN?: string
}

export class KeycloakError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

// Refused by our rules, not by Keycloak: the route answers 409.
export class ConflictError extends Error {}

const ACCOUNT_ID = /^c[0-9a-hjkmnp-tv-z]{5}$/
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const BOX_ID = /^[bc][0-9a-hjkmnp-tv-z]{5}$/
const ID_LETTERS = '0123456789abcdefghjkmnpqrstvwxyz'

type Org = {
  id: string
  alias: string
  name: string
  attributes?: Record<string, string[]>
}
type Group = {
  id: string
  name: string
  path: string
  attributes?: Record<string, string[]>
  description?: string
}
type RealmRole = { id: string; name: string }
type KcUser = {
  id: string
  email?: string
  firstName?: string
  lastName?: string
  username?: string
  emailVerified?: boolean
  enabled?: boolean
}

// Null when a binding is missing: the account routes then answer 404, and
// the Team page stays on demo data.
// The Workers runtime refuses fetch called as a method of another object
// ("Illegal invocation"), so the default calls the global fetch plainly.
const globalFetch: typeof fetch = (input, init) => fetch(input, init)

export function directoryFrom(
  env: KeycloakEnv,
  fetcher: typeof fetch = globalFetch
): AccountsDirectory | null {
  const need = [
    env.KEYCLOAK_ADMIN_ORIGIN,
    env.KEYCLOAK_ISSUER,
    env.KEYCLOAK_CLIENT_ID,
    env.KEYCLOAK_CLIENT_SECRET,
    env.KEYCLOAK_ACCESS_CLIENT_ID,
    env.KEYCLOAK_ACCESS_CLIENT_SECRET,
  ]
  if (need.some((v) => !v)) return null
  return new KeycloakDirectory(env as Required<KeycloakEnv>, fetcher)
}

// Arc Forge's own account (platform-customer-gateway STAFF_ACCOUNT): its
// boxes admit only the people on their lists, never every member.
const ARC_FORGE_ACCOUNT = installation.staffAccount

export class KeycloakDirectory implements AccountsDirectory {
  private token: { value: string; until: number } | null = null

  constructor(
    private readonly env: Required<KeycloakEnv>,
    private readonly fetcher: typeof fetch = globalFetch,
    private readonly now: () => number = Date.now
  ) {}

  private async accessToken(): Promise<string> {
    if (this.token && this.token.until > this.now()) return this.token.value
    const res = await this.fetcher(
      `${this.env.KEYCLOAK_ISSUER}/protocol/openid-connect/token`,
      {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.env.KEYCLOAK_CLIENT_ID,
          client_secret: this.env.KEYCLOAK_CLIENT_SECRET,
        }),
      }
    )
    if (!res.ok) throw new KeycloakError(res.status, 'token')
    const body = (await res.json()) as {
      access_token: string
      expires_in: number
    }
    this.token = {
      value: body.access_token,
      until: this.now() + Math.max(0, body.expires_in - 10) * 1000,
    }
    return body.access_token
  }

  // One admin call on the Organizations API. Only this path family is
  // routed at the edge, so the Worker never builds any other path.
  private async call(
    method: string,
    path: string,
    body?: unknown,
    form?: Record<string, string>
  ): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${await this.accessToken()}`,
      'cf-access-client-id': this.env.KEYCLOAK_ACCESS_CLIENT_ID,
      'cf-access-client-secret': this.env.KEYCLOAK_ACCESS_CLIENT_SECRET,
    }
    let payload: BodyInit | undefined
    if (form) payload = new URLSearchParams(form)
    else if (body !== undefined) {
      headers['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    return this.fetcher(
      `${this.env.KEYCLOAK_ADMIN_ORIGIN}/admin/realms/arcforge/organizations${path}`,
      { method, headers, body: payload }
    )
  }

  // The second path family: one person's realm role mappings, for the
  // sign-in rule. The edge routes only .../role-mappings/realm and
  // .../role-mappings/realm/available for a user ID.
  private async roleMappings(
    method: string,
    uid: string,
    available = false,
    body?: RealmRole[]
  ): Promise<Response> {
    if (!USER_ID.test(uid)) throw new KeycloakError(404, 'no such person')
    return this.fetcher(
      `${this.env.KEYCLOAK_ADMIN_ORIGIN}/admin/realms/arcforge/users/${uid}/role-mappings/realm${available ? '/available' : ''}`,
      {
        method,
        headers: {
          authorization: `Bearer ${await this.accessToken()}`,
          'cf-access-client-id': this.env.KEYCLOAK_ACCESS_CLIENT_ID,
          'cf-access-client-secret': this.env.KEYCLOAK_ACCESS_CLIENT_SECRET,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }
    )
  }

  private async ok(res: Response, what: string): Promise<Response> {
    if (!res.ok) throw new KeycloakError(res.status, what)
    return res
  }

  private async json<T>(res: Response, what: string): Promise<T> {
    return (await (await this.ok(res, what)).json()) as T
  }

  // Keycloak 26.8.1 has no lookup by alias, but its attribute search
  // matches the alias. Check the alias anyway.
  private async org(accountId: string): Promise<Org | null> {
    if (!ACCOUNT_ID.test(accountId)) return null
    const all = await this.json<Org[]>(
      await this.call(
        'GET',
        `?q=${encodeURIComponent(`alias:${accountId}`)}&briefRepresentation=false`
      ),
      'find account'
    )
    return all.find((o) => o.alias === accountId) ?? null
  }

  private async mustOrg(accountId: string): Promise<Org> {
    const org = await this.org(accountId)
    if (!org) throw new KeycloakError(404, 'no such account')
    return org
  }

  private async group(
    org: Org,
    path: string,
    full = false
  ): Promise<Group | null> {
    const res = await this.call(
      'GET',
      `/${org.id}/groups/group-by-path/${path.split('/').map(encodeURIComponent).join('/')}${full ? '?briefRepresentation=false' : ''}`
    )
    if (res.status === 404) return null
    return this.json<Group>(res, 'group')
  }

  // Makes /a, then /a/b, and so on. Organization groups only.
  private async ensureGroup(org: Org, path: string): Promise<Group> {
    const parts = path.split('/')
    let parent: Group | null = null
    for (let i = 0; i < parts.length; i++) {
      const at = parts.slice(0, i + 1).join('/')
      let g = await this.group(org, at)
      if (!g) {
        const res: Response = parent
          ? await this.call('POST', `/${org.id}/groups/${parent.id}/children`, {
              name: parts[i],
            })
          : await this.call('POST', `/${org.id}/groups`, { name: parts[i] })
        // 409: made by a request running at the same time.
        if (!res.ok && res.status !== 409)
          throw new KeycloakError(res.status, 'make group')
        g = await this.group(org, at)
        if (!g) throw new KeycloakError(500, 'group missing after create')
      }
      parent = g
    }
    return parent!
  }

  private async groupMembers(org: Org, group: Group): Promise<KcUser[]> {
    return this.json<KcUser[]>(
      await this.call(
        'GET',
        `/${org.id}/groups/${group.id}/members?first=0&max=1000&briefRepresentation=true`
      ),
      'group members'
    )
  }

  private async memberGroups(org: Org, uid: string): Promise<Group[] | null> {
    const res = await this.call(
      'GET',
      `/${org.id}/members/${encodeURIComponent(uid)}/groups?briefRepresentation=true`
    )
    if (res.status === 404) return null
    return this.json<Group[]>(res, 'member groups')
  }

  private static roleFrom(groups: Group[]): Role {
    const paths = new Set(groups.map((g) => g.path))
    if (paths.has('/owners')) return 'owner'
    if (paths.has('/admins')) return 'admin'
    return 'member'
  }

  // A pending creator joins by the self-invite; at their first call after
  // that, an account with no Owner gets its creator as Owner. An adopted
  // account (createAccountFor) has no creator: the member whose checked
  // email is its owner_email becomes Owner instead.
  private async heal(org: Org, uid: string): Promise<boolean> {
    const ownerEmail = org.attributes?.owner_email?.[0]
    if (org.attributes?.created_by?.[0] !== uid && !ownerEmail) return false
    const owners = await this.ensureGroup(org, 'owners')
    if (org.attributes?.created_by?.[0] !== uid) {
      if ((await this.groupMembers(org, owners)).length > 0) return false
      const res = await this.call(
        'GET',
        `/${org.id}/members/${encodeURIComponent(uid)}`
      )
      if (res.status === 404) return false
      const person = await this.json<KcUser>(res, 'member')
      if (
        person.emailVerified !== true ||
        (person.email ?? '').toLowerCase() !== ownerEmail
      )
        return false
    }
    if ((await this.groupMembers(org, owners)).length > 0) return false
    await this.ok(
      await this.call(
        'PUT',
        `/${org.id}/groups/${owners.id}/members/${encodeURIComponent(uid)}`
      ),
      'heal owner'
    )
    return true
  }

  async roleOf(accountId: string, uid: string): Promise<Role | null> {
    const org = await this.org(accountId)
    if (!org) return null
    return this.roleIn(org, uid)
  }

  async groupMemberIds(accountId: string, path: string): Promise<string[]> {
    const org = await this.mustOrg(accountId)
    const g = await this.group(org, path)
    return g ? (await this.groupMembers(org, g)).map((u) => u.id) : []
  }

  async setInGroup(accountId: string, uid: string, path: string, on: boolean) {
    if (!USER_ID.test(uid)) throw new KeycloakError(404, 'no such person')
    const org = await this.mustOrg(accountId)
    const g = on
      ? await this.ensureGroup(org, path)
      : await this.group(org, path)
    if (!g) return
    await this.ok(
      await this.call(
        on ? 'PUT' : 'DELETE',
        `/${org.id}/groups/${g.id}/members/${encodeURIComponent(uid)}`
      ),
      on ? 'add to group' : 'take from group'
    )
  }

  async verifiedMemberInAnyGroup(
    accountId: string,
    uid: string,
    paths: readonly string[]
  ) {
    if (!USER_ID.test(uid)) return false
    const org = await this.org(accountId)
    if (!org) return false
    const res = await this.call(
      'GET',
      `/${org.id}/members/${encodeURIComponent(uid)}`
    )
    if (!res.ok) return false
    const u = (await res.json()) as KcUser
    if (
      u.id !== uid ||
      u.enabled !== true ||
      u.emailVerified !== true ||
      !u.email?.trim()
    )
      return false
    const groups = await this.memberGroups(org, uid)
    return (
      groups?.some((g) => paths.some((path) => g.path === `/${path}`)) === true
    )
  }

  async inGroup(accountId: string, uid: string, path: string) {
    const org = await this.org(accountId)
    if (!org) return false
    const groups = await this.memberGroups(org, uid)
    return !!groups?.some((g) => g.path === `/${path}`)
  }

  async memberGroupPaths(accountId: string, uid: string) {
    const org = await this.org(accountId)
    const groups = org ? await this.memberGroups(org, uid) : null
    return new Set(groups?.flatMap((g) => (g.path ? [g.path] : [])))
  }

  private async roleIn(org: Org, uid: string): Promise<Role | null> {
    const groups = await this.memberGroups(org, uid)
    if (!groups) return null
    const role = KeycloakDirectory.roleFrom(groups)
    if (role === 'member' && (await this.heal(org, uid))) return 'owner'
    return role
  }

  private async orgsOf(uid: string): Promise<Org[]> {
    const res = await this.call(
      'GET',
      `/members/${encodeURIComponent(uid)}/organizations?briefRepresentation=false`
    )
    if (res.status === 404) return []
    return this.json<Org[]>(res, 'accounts of')
  }

  async membershipsOf(uid: string): Promise<AccountRef[]> {
    return (await this.orgsOf(uid))
      .filter((org) => ACCOUNT_ID.test(org.alias))
      .map((org) => ({ id: org.alias, name: accountName(org) }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  // Read through one of the person's accounts: the admin route carries only
  // the Organizations path family (tofu/keycloak-host admin-api.tf).
  async nameOf(uid: string): Promise<{ first: string; last: string } | null> {
    const org = (await this.orgsOf(uid))[0]
    if (!org) return null
    const res = await this.call(
      'GET',
      `/${org.id}/members/${encodeURIComponent(uid)}`
    )
    if (!res.ok) return null
    const u = (await res.json()) as KcUser
    return { first: u.firstName ?? '', last: u.lastName ?? '' }
  }

  async accountsOf(uid: string): Promise<Account[]> {
    const orgs = await this.orgsOf(uid)
    const out: Account[] = []
    for (const org of orgs) {
      if (!ACCOUNT_ID.test(org.alias)) continue
      const role = await this.roleIn(org, uid)
      if (role) out.push({ id: org.alias, name: accountName(org), role })
    }
    // A person who joined by an invite gets their accounts' rule here, at
    // their first visit. A failure must not lock them out of the console:
    // the Owner's save shows it instead.
    try {
      await this.applyRule(uid, orgs)
    } catch (e) {
      // eslint-disable-next-line no-console -- Workers logs keep it
      console.error('sign-in rule not applied', uid, e)
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  async account(accountId: string): Promise<AccountRef | null> {
    const org = await this.org(accountId)
    return org ? { id: org.alias, name: accountName(org) } : null
  }

  // Keycloak's search matches the organisation name or a domain.
  async accountsNamed(text: string): Promise<AccountRef[]> {
    const all = await this.json<Org[]>(
      await this.call(
        'GET',
        `?search=${encodeURIComponent(text)}&first=0&max=20&briefRepresentation=true`
      ),
      'find accounts'
    )
    return all
      .filter((o) => ACCOUNT_ID.test(o.alias))
      .map((o) => ({ id: o.alias, name: accountName(o) }))
  }

  // The edge lets the console reach no realm user search, only the
  // Organizations API (tofu/keycloak-host admin-api.tf). So this looks in
  // each account's members for the exact email.
  async accountsWithEmail(email: string) {
    const address = email.trim().toLowerCase()
    const orgs = await this.json<Org[]>(
      await this.call(
        'GET',
        `?first=0&max=${EMAIL_SEARCH_LIMIT + 1}&briefRepresentation=true`
      ),
      'list accounts'
    )
    const accounts: AccountRef[] = []
    for (const org of orgs.slice(0, EMAIL_SEARCH_LIMIT)) {
      if (!ACCOUNT_ID.test(org.alias)) continue
      const found = await this.json<KcUser[]>(
        await this.call(
          'GET',
          `/${org.id}/members?search=${encodeURIComponent(address)}&exact=true&first=0&max=5&briefRepresentation=true`
        ),
        'find member'
      )
      if (found.some((u) => (u.email ?? '').toLowerCase() === address))
        accounts.push({ id: org.alias, name: accountName(org) })
    }
    return { accounts, complete: orgs.length <= EMAIL_SEARCH_LIMIT }
  }

  async signinRule(accountId: string): Promise<SigninRule> {
    return ruleOf(await this.mustOrg(accountId))
  }

  async setSigninRule(accountId: string, rule: SigninRule): Promise<void> {
    if (!SIGNIN_RULES.includes(rule)) throw new ConflictError('unknown rule')
    const org = await this.mustOrg(accountId)
    if (ruleOf(org) !== rule) {
      await this.ok(
        await this.call('PUT', `/${org.id}`, {
          ...org,
          attributes: { ...org.attributes, signin_rule: [rule] },
        }),
        'save sign-in rule'
      )
    }
    // Every member, also when the rule was already saved: a run that
    // failed half way is finished by the next save.
    const members = await this.json<KcUser[]>(
      await this.call(
        'GET',
        `/${org.id}/members?first=0&max=1000&briefRepresentation=true`
      ),
      'members'
    )
    for (const m of members) {
      const res = await this.call(
        'GET',
        `/members/${encodeURIComponent(m.id)}/organizations?briefRepresentation=false`
      )
      await this.applyRule(m.id, await this.json<Org[]>(res, 'accounts of'))
    }
  }

  // Gives the person the role of the strictest rule among their accounts,
  // and takes away the other rule role.
  private async applyRule(uid: string, orgs: Org[]): Promise<void> {
    const rules = orgs.filter((o) => ACCOUNT_ID.test(o.alias)).map(ruleOf)
    const want = rules.includes('security-key')
      ? RULE_ROLES['security-key']
      : rules.includes('second-step')
        ? RULE_ROLES['second-step']
        : null
    const ruleNames = Object.values(RULE_ROLES)
    const held = (
      await this.json<RealmRole[]>(
        await this.roleMappings('GET', uid),
        'rule roles'
      )
    ).filter((r) => ruleNames.includes(r.name))
    const drop = held.filter((r) => r.name !== want)
    if (want && !held.some((r) => r.name === want)) {
      const role = (
        await this.json<RealmRole[]>(
          await this.roleMappings('GET', uid, true),
          'rule roles available'
        )
      ).find((r) => r.name === want)
      if (!role) throw new KeycloakError(500, 'rule role missing')
      // Give the new rule before taking the old one: never a moment with
      // less than the account asks for.
      await this.ok(
        await this.roleMappings('POST', uid, false, [
          { id: role.id, name: role.name },
        ]),
        'give rule'
      )
    }
    if (drop.length)
      await this.ok(
        await this.roleMappings(
          'DELETE',
          uid,
          false,
          drop.map((r) => ({ id: r.id, name: r.name }))
        ),
        'take rule'
      )
  }

  // The name the customer sees; the stored name keeps its " (<ID>)" tail.
  async renameAccount(accountId: string, name: string): Promise<void> {
    const org = await this.mustOrg(accountId)
    const stored = `${name} (${org.alias})`
    if (org.name === stored) return
    const res = await this.call('PUT', `/${org.id}`, { ...org, name: stored })
    if (res.status === 409) throw new ConflictError('that name is taken')
    await this.ok(res, 'rename account')
  }

  async createAccount(
    uid: string,
    name: string,
    recipient: { email: string } | { orderId: string }
  ) {
    const order = 'orderId' in recipient ? recipient.orderId : undefined
    const email =
      'email' in recipient ? recipient.email.trim().toLowerCase() : undefined
    if (!email && !order)
      throw new ConflictError('missing invitation recipient')
    const clean = name.trim().replace(/\s+/g, ' ').slice(0, 80)
    if (!clean) throw new ConflictError('name is empty')
    const matches = (org: Org) =>
      ACCOUNT_ID.test(org.alias) &&
      org.attributes?.created_by?.[0] === uid &&
      (order
        ? org.attributes?.creation_order?.[0] === order
        : !org.attributes?.creation_order && accountName(org) === clean)
    const populated = async (org: Org) =>
      (
        await this.json<KcUser[]>(
          await this.call(
            'GET',
            `/${org.id}/members?first=0&max=1&briefRepresentation=true`
          ),
          'check pending account'
        )
      ).length > 0
    const recover = async (org: Org) => {
      if (!matches(org)) return null
      if (order && (await this.memberGroups(org, uid)))
        return { id: org.alias, name: accountName(org), pending: false }
      // A creator may have left or been removed. Never use a populated account.
      if (await populated(org)) {
        if (order) throw new ConflictError('check order account membership')
        return null
      }
      return finish(org)
    }
    const finish = async (org: Org) => {
      await this.ensureGroup(org, 'owners')
      await this.ensureGroup(org, 'admins')
      await this.inviteSelf(org, uid, email)
      return { id: org.alias, name: accountName(org), pending: true }
    }
    // Legacy accounts used random aliases. Recover interrupted creates too.
    const mine = await this.json<Org[]>(
      await this.call(
        'GET',
        `?q=${encodeURIComponent(`created_by:${uid}`)}&briefRepresentation=false`
      ),
      'find pending'
    )
    for (const org of mine) {
      const pending = await recover(org)
      if (pending) return pending
    }
    // Concurrent requests must contend for the same alias in Keycloak.
    // The random creator UUID and name are never exposed in the ID.
    const bytes = new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(JSON.stringify([uid, clean, order]))
      )
    )
    for (let tries = 0; tries < 5; tries++) {
      const id = newAccountId((n) => bytes.slice(tries * n, (tries + 1) * n))
      const res = await this.call('POST', '', {
        name: `${clean} (${id})`,
        alias: id,
        enabled: true,
        redirectUrl: this.env.CONSOLE_ORIGIN || undefined,
        attributes: {
          created_by: [uid],
          ...(order ? { creation_order: [order] } : {}),
          created_at: [new Date(this.now()).toISOString()],
        },
      })
      if (res.status === 409) {
        const existing = await this.mustOrg(id)
        if (matches(existing)) {
          if (order || !(await populated(existing)))
            throw new ConflictError(
              'account creation in progress. Check your email before retrying.'
            )
        }
        continue
      }
      await this.ok(res, 'make account')
      return finish(await this.mustOrg(id))
    }
    throw new KeycloakError(500, 'no free account ID')
  }

  async createAccountFor(email: string, name: string) {
    const address = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 254)
      throw new ConflictError('give one email address')
    const clean = name.trim().replace(/\s+/g, ' ').slice(0, 80)
    if (!clean) throw new ConflictError('name is empty')
    for (let tries = 0; tries < 5; tries++) {
      const id = newAccountId()
      const res = await this.call('POST', '', {
        name: `${clean} (${id})`,
        alias: id,
        enabled: true,
        redirectUrl: this.env.CONSOLE_ORIGIN || undefined,
        attributes: {
          owner_email: [address],
          created_at: [new Date(this.now()).toISOString()],
        },
      })
      if (res.status === 409) continue
      await this.ok(res, 'make account')
      const org = await this.mustOrg(id)
      await this.ensureGroup(org, 'owners')
      await this.ensureGroup(org, 'admins')
      await this.invite(id, address)
      return { id, name: accountName(org) }
    }
    throw new KeycloakError(500, 'no free account ID')
  }

  // Only the signed-in identity or the explicitly invited address can
  // identify a recipient. Checkout webhooks have just the creator UID.
  private async resendOpen(org: Org, email: string): Promise<boolean> {
    const rows = await this.json<
      { id: string; email: string; status?: string }[]
    >(
      await this.call(
        'GET',
        `/${org.id}/invitations?email=${encodeURIComponent(email)}`
      ),
      'invitations'
    )
    const mine = rows.filter((i) => i.email.toLowerCase() === email)
    if (!mine.length) return false
    if (mine.length !== 1) throw new ConflictError('multiple invitations found')
    const invite = mine[0]
    const path = await this.invitation(org, invite.id)
    // Commit removal separately. A duplicate insert can fail after Keycloak
    // sends email, leaving the mailed token without a persisted invitation.
    if (invite.status === 'EXPIRED') {
      await this.ok(await this.call('DELETE', path), 'remove expired invite')
      return false
    }
    if (invite.status !== 'PENDING')
      throw new ConflictError('check invitation status')
    await this.inviteResult(
      await this.call('POST', path + '/resend'),
      'resend invite'
    )
    return true
  }

  private async inviteResult(res: Response, operation: string) {
    if (res.status === 409) {
      const body = (await res.json().catch(() => null)) as {
        errorMessage?: string
      } | null
      if (body?.errorMessage === 'User already a member of the organization')
        throw new ConflictError('already a member')
      throw new ConflictError(
        'invitation conflict. Check pending invitations before retrying.'
      )
    }
    await this.ok(res, operation)
  }

  private async orderInvites(org: Org) {
    return this.json<{ id: string; status: string }[]>(
      await this.call('GET', `/${org.id}/invitations`),
      'order invitations'
    )
  }

  private async inviteSelf(org: Org, uid: string, email?: string) {
    if (email) {
      if (await this.resendOpen(org, email)) return
    } else {
      // Only the same paid order can reach this organization on replay.
      // No email claim is available. Never rotate or cancel another link.
      const rows = await this.orderInvites(org)
      const issued = org.attributes?.creator_invitation?.[0]
      if (issued && rows.some((i) => i.id === issued && i.status === 'PENDING'))
        return
      if (rows.length) throw new ConflictError('check order invitations')
    }
    await this.inviteResult(
      await this.call(
        'POST',
        `/${org.id}/members/invite-existing-user`,
        undefined,
        { id: uid }
      ),
      'invite creator'
    )
    if (!email) {
      // The UID-only send returns 204. Record the sole new invitation for
      // retries after the order write fails. Ambiguous delivery needs review.
      const rows = await this.orderInvites(org)
      if (rows.length !== 1 || !rows[0].id || rows[0].status !== 'PENDING')
        throw new ConflictError('check order invitations')
      const current = await this.mustOrg(org.alias)
      if (
        current.id !== org.id ||
        current.attributes?.creation_order?.[0] !==
          org.attributes?.creation_order?.[0]
      )
        throw new ConflictError('check order account')
      await this.ok(
        await this.call('PUT', `/${org.id}`, {
          ...current,
          attributes: {
            ...current.attributes,
            creator_invitation: [rows[0].id],
          },
        }),
        'record creator invitation'
      )
    }
  }

  async members(accountId: string): Promise<Member[]> {
    const org = await this.mustOrg(accountId)
    const all = await this.json<KcUser[]>(
      await this.call(
        'GET',
        `/${org.id}/members?first=0&max=1000&briefRepresentation=true`
      ),
      'members'
    )
    const ids = async (path: string) => {
      const g = await this.group(org, path)
      return new Set(
        g ? (await this.groupMembers(org, g)).map((u) => u.id) : []
      )
    }
    const owners = await ids('owners')
    const admins = await ids('admins')
    return all.map((u) => ({
      uid: u.id,
      email: u.email ?? '',
      name:
        [u.firstName, u.lastName].filter(Boolean).join(' ') || (u.email ?? ''),
      role: owners.has(u.id) ? 'owner' : admins.has(u.id) ? 'admin' : 'member',
    }))
  }

  async setRole(accountId: string, uid: string, role: Role): Promise<void> {
    const org = await this.mustOrg(accountId)
    const current = await this.roleIn(org, uid)
    if (!current) throw new KeycloakError(404, 'not a member')
    if (current === role) return
    const owners = await this.ensureGroup(org, 'owners')
    const admins = await this.ensureGroup(org, 'admins')
    if (
      current === 'owner' &&
      (await this.groupMembers(org, owners)).length < 2
    )
      throw new ConflictError('an account keeps one Owner')
    const member = (g: Group) =>
      `/${org.id}/groups/${g.id}/members/${encodeURIComponent(uid)}`
    // Add the new role first, so a failure never leaves fewer rights to a
    // person who was meant to keep them.
    if (role === 'owner')
      await this.ok(await this.call('PUT', member(owners)), 'set owner')
    if (role === 'admin')
      await this.ok(await this.call('PUT', member(admins)), 'set admin')
    if (role !== 'owner' && current === 'owner')
      await this.ok(await this.call('DELETE', member(owners)), 'unset owner')
    if (current === 'admin' && role !== 'admin')
      await this.ok(await this.call('DELETE', member(admins)), 'unset admin')
  }

  async invite(accountId: string, email: string): Promise<void> {
    const org = await this.mustOrg(accountId)
    const address = email.trim().toLowerCase()
    if (await this.resendOpen(org, address)) return
    const res = await this.call(
      'POST',
      `/${org.id}/members/invite-user`,
      undefined,
      {
        email: address,
      }
    )
    await this.inviteResult(res, 'invite')
  }

  async invitations(accountId: string): Promise<Invitation[]> {
    const org = await this.mustOrg(accountId)
    const all = await this.json<
      { id: string; email: string; sentDate?: number; status?: string }[]
    >(await this.call('GET', `/${org.id}/invitations`), 'invitations')
    return all
      .filter((i) => (i.status ?? 'PENDING') === 'PENDING')
      .map((i) => ({
        id: i.id,
        email: i.email,
        sentAt: i.sentDate
          ? new Date(i.sentDate * 1000).toISOString()
          : undefined,
      }))
  }

  private async invitation(org: Org, inviteId: string): Promise<string> {
    if (!/^[0-9a-f-]{36}$/.test(inviteId))
      throw new KeycloakError(404, 'no such invite')
    return `/${org.id}/invitations/${inviteId}`
  }

  async cancelInvite(accountId: string, inviteId: string): Promise<void> {
    const org = await this.mustOrg(accountId)
    await this.ok(
      await this.call('DELETE', await this.invitation(org, inviteId)),
      'cancel invite'
    )
  }

  // Keycloak 26.8.1 gives the resent invite a new ID: list again after it.
  async resendInvite(accountId: string, inviteId: string): Promise<void> {
    const org = await this.mustOrg(accountId)
    await this.inviteResult(
      await this.call('POST', `${await this.invitation(org, inviteId)}/resend`),
      'resend invite'
    )
  }

  // Waits on the owner’s choice of how a member leaves (platform#821): the
  // console-accounts key cannot remove a membership in Keycloak 26.8.1.
  async removeMember(): Promise<void> {
    throw new KeycloakError(501, 'remove member is not built yet')
  }

  // The box group owns its grant, next to its users.
  async supportGrant(
    accountId: string,
    boxId: string
  ): Promise<SupportGrant | null> {
    if (!BOX_ID.test(boxId)) throw new KeycloakError(404, 'no such box')
    const org = await this.mustOrg(accountId)
    const group = await this.group(org, `boxes/${boxId}`, true)
    const raw = group?.attributes?.support_grant?.[0]
    if (!raw) return null
    try {
      const grant = JSON.parse(raw) as Partial<SupportGrant> | null
      if (
        !grant ||
        typeof grant !== 'object' ||
        Array.isArray(grant) ||
        Object.keys(grant).sort().join(',') !== 'at,granted_by,reason,until' ||
        typeof grant.at !== 'string' ||
        !Number.isFinite(Date.parse(grant.at)) ||
        typeof grant.granted_by !== 'string' ||
        !USER_ID.test(grant.granted_by) ||
        typeof grant.reason !== 'string' ||
        (grant.until !== null &&
          (typeof grant.until !== 'string' ||
            !Number.isFinite(Date.parse(grant.until))))
      )
        throw new Error('invalid support grant')
      return grant as SupportGrant
    } catch {
      throw new KeycloakError(502, 'invalid support grant')
    }
  }

  async setSupportGrant(
    accountId: string,
    boxId: string,
    grant: SupportGrant
  ): Promise<void> {
    if (!BOX_ID.test(boxId)) throw new KeycloakError(404, 'no such box')
    const org = await this.mustOrg(accountId)
    const group =
      (await this.group(org, `boxes/${boxId}`, true)) ??
      (await this.ensureGroup(org, `boxes/${boxId}`))
    await this.ok(
      await this.call('PUT', `/${org.id}/groups/${group.id}`, {
        name: group.name,
        description: group.description,
        attributes: {
          ...group.attributes,
          support_grant: [JSON.stringify(grant)],
        },
      }),
      'set support grant'
    )
  }

  async supportGrants(
    accountId: string,
    boxId: string | null
  ): Promise<string[]> {
    if (boxId !== null && !BOX_ID.test(boxId))
      throw new KeycloakError(404, 'no such box')
    const org = await this.mustOrg(accountId)
    if (boxId === null) return org.attributes?.support_grants ?? []
    const group = await this.group(org, `boxes/${boxId}`, true)
    return group?.attributes?.support_grants ?? []
  }

  async setSupportGrants(
    accountId: string,
    boxId: string | null,
    values: string[]
  ): Promise<void> {
    if (boxId !== null && !BOX_ID.test(boxId))
      throw new KeycloakError(404, 'no such box')
    if (values.some((v) => typeof v !== 'string' || v.length > 255))
      throw new ConflictError('a grant line is too long')
    const org = await this.mustOrg(accountId)
    if (boxId === null) {
      await this.ok(
        await this.call('PUT', `/${org.id}`, {
          ...org,
          attributes: { ...org.attributes, support_grants: values },
        }),
        'set account support grants'
      )
      return
    }
    const group =
      (await this.group(org, `boxes/${boxId}`, true)) ??
      (await this.ensureGroup(org, `boxes/${boxId}`))
    await this.ok(
      await this.call('PUT', `/${org.id}/groups/${group.id}`, {
        name: group.name,
        description: group.description,
        attributes: { ...group.attributes, support_grants: values },
      }),
      'set box support grants'
    )
  }

  // The people who can open a box. Every member opens every box of their
  // account by default (24 Nov 2026): Owners and Admins administer
  // it, Users operate it. The box groups /operate and /administer add to
  // that, and the box's no-access list (/blocked) takes a person off.
  // platform-customer-gateway reads the same lists in the same way.
  async boxUsers(accountId: string, boxId: string): Promise<BoxUser[]> {
    if (!BOX_ID.test(boxId)) throw new KeycloakError(404, 'no such box')
    const org = await this.mustOrg(accountId)
    const out = new Map<string, BoxUser>()
    // As the gateway reader: only enabled people with a verified email. Arc
    // Forge's own boxes keep their explicit staff lists (no default).
    const all =
      accountId === ARC_FORGE_ACCOUNT
        ? []
        : await this.json<KcUser[]>(
            await this.call(
              'GET',
              `/${org.id}/members?first=0&max=1000&briefRepresentation=true`
            ),
            'members'
          )
    const managers = new Set<string>()
    for (const path of ['owners', 'admins']) {
      const g = await this.group(org, path)
      if (g) for (const u of await this.groupMembers(org, g)) managers.add(u.id)
    }
    for (const u of all)
      if (u.enabled === true && u.emailVerified === true && u.email)
        out.set(u.id, {
          uid: u.id,
          email: u.email,
          level: managers.has(u.id) ? 'administer' : 'operate',
        })
    for (const level of ['operate', 'administer'] as const) {
      const g = await this.group(org, `boxes/${boxId}/${level}`)
      if (!g) continue
      for (const u of await this.groupMembers(org, g))
        if (level === 'administer' || out.get(u.id)?.level !== 'administer')
          out.set(u.id, { uid: u.id, email: u.email ?? '', level })
    }
    const blocked = await this.group(org, `boxes/${boxId}/blocked`)
    if (blocked)
      for (const u of await this.groupMembers(org, blocked)) out.delete(u.id)
    return [...out.values()]
  }

  async setBoxUser(
    accountId: string,
    boxId: string,
    uid: string,
    level: BoxLevel | null
  ): Promise<void> {
    if (!BOX_ID.test(boxId)) throw new KeycloakError(404, 'no such box')
    const org = await this.mustOrg(accountId)
    const groups = await this.memberGroups(org, uid)
    if (!groups) throw new KeycloakError(404, 'not a member')
    const inside = new Set(groups.map((g) => g.path))
    // Both groups always: the gateway's box user list
    // (platform-customer-gateway) reads both and refuses a box that lacks one.
    for (const l of ['operate', 'administer'] as const) {
      const path = `boxes/${boxId}/${l}`
      const g = await this.ensureGroup(org, path)
      const at = `/${org.id}/groups/${g.id}/members/${encodeURIComponent(uid)}`
      if (l === level) await this.ok(await this.call('PUT', at), 'set box user')
      // Keycloak answers 400 to leaving a group the person is not in.
      else if (inside.has(`/${path}`))
        await this.ok(await this.call('DELETE', at), 'unset box user')
    }
  }
}

function ruleOf(org: Org): SigninRule {
  const v = org.attributes?.signin_rule?.[0]
  return SIGNIN_RULES.includes(v as SigninRule) ? (v as SigninRule) : 'none'
}

// Keycloak needs a unique organisation name, so the stored name ends with
// " (<account ID>)". The customer sees only the name they typed.
export function accountName(org: { name: string; alias: string }) {
  const tail = ` (${org.alias})`
  return org.name.endsWith(tail) ? org.name.slice(0, -tail.length) : org.name
}

export function newAccountId(random: (n: number) => Uint8Array = randomBytes) {
  // Five low bits select one of 32 letters. Keep existing account aliases stable.
  return 'c' + [...random(5)].map((b) => ID_LETTERS[b & 31]).join('')
}

function randomBytes(n: number) {
  return crypto.getRandomValues(new Uint8Array(n))
}
