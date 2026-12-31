// The one place that decides who may do what in a customer account
// (platform#821). Roles are read live from Keycloak on every call; a role in
// a token is never trusted. The UI only hides buttons: this file enforces.
import type { Identity } from './access'
import type { AccountsDirectory, Role } from './keycloak'

export type { Role }

export type Permission =
  | 'account.read'
  | 'account.close'
  | 'account.rename'
  | 'members.read'
  | 'members.invite'
  | 'members.remove'
  | 'admins.manage'
  | 'owners.manage'
  | 'boxes.read'
  | 'boxes.users.manage'
  | 'boxes.support.manage'
  | 'support.account.manage'
  | 'boxes.buy'
  | 'boxes.remove'
  | 'boxes.resize'
  | 'local-gateways.manage'
  | 'boxes.backups.manage'
  | 'boxes.devices.manage'
  | 'boxes.settings.manage'
  | 'boxes.appearance.manage'
  | 'support.tickets'
  | 'boxes.tickets.manage'
  | 'signin.manage'
  | 'billing.manage'

// Owner: everything. Admin: people and box lists, but never Owners or
// Admins, never billing. User ('member' on the wire): their own view.
// "boxes.read" for a member means the boxes they are on; routes filter.
const MATRIX: Record<Permission, readonly Role[]> = {
  'account.read': ['owner', 'admin', 'member'],
  'account.close': ['owner'],
  'account.rename': ['owner', 'admin'],
  'members.read': ['owner', 'admin', 'member'],
  'members.invite': ['owner', 'admin'],
  'members.remove': ['owner', 'admin'],
  'admins.manage': ['owner'],
  'owners.manage': ['owner'],
  'boxes.read': ['owner', 'admin', 'member'],
  'boxes.users.manage': ['owner', 'admin'],
  'boxes.support.manage': ['owner', 'admin'],
  // Staff support access across the whole account (routes/support-access.ts).
  'support.account.manage': ['owner'],
  'boxes.buy': ['owner'],
  // Delete a paid box and stop its bill (routes/removals.ts): the Owner
  // only, as only the Owner buys and pays.
  'boxes.remove': ['owner'],
  // Grow a paid box to a bigger size (routes/resizes.ts): the Owner only,
  // as it changes the bill.
  'boxes.resize': ['owner'],
  'local-gateways.manage': ['owner'],
  // Back up, restore, delete and export a box (routes/backups.ts).
  'boxes.backups.manage': ['owner', 'admin'],
  // Approve, refuse or remove a computer on a box (routes/devices.ts).
  'boxes.devices.manage': ['owner', 'admin'],
  // Change a box's user-owned connector fields (routes/connector.ts).
  'boxes.settings.manage': ['owner', 'admin'],
  // The agent's mascot on its card (routes/appearance.ts).
  'boxes.appearance.manage': ['owner', 'admin'],
  // Open, read and answer support tickets (routes/tickets.ts). A User sees
  // only the tickets they opened; Owners and Admins see every ticket.
  'support.tickets': ['owner', 'admin', 'member'],
  // What a box's agent may do with tickets (routes/ticket-access.ts).
  'boxes.tickets.manage': ['owner', 'admin'],
  // The account's sign-in rule (keycloak.ts): the Owner's choice.
  'signin.manage': ['owner'],
  // The card, the invoices and a cancel (Stripe customer portal).
  'billing.manage': ['owner'],
}

export function allowed(role: Role, permission: Permission): boolean {
  return MATRIX[permission].includes(role)
}

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 405 | 409 | 503,
    message: string
  ) {
    super(message)
  }
}

// 404 if the person is not a member (an outsider must not learn that the
// account exists), 403 if a member lacks the permission. Returns the
// caller's live role.
export async function authorize(
  dir: AccountsDirectory,
  identity: Identity,
  accountId: string,
  permission: Permission
): Promise<Role> {
  if (!identity.uid) throw new HttpError(404, 'not found')
  const role = await dir.roleOf(accountId, identity.uid)
  if (!role) throw new HttpError(404, 'not found')
  if (!allowed(role, permission)) throw new HttpError(403, 'forbidden')
  return role
}

// Removing a person: an Admin may remove a User only. Removing an Admin or
// an Owner needs a live Owner. Role changes are Owner only (the matrix).
export function mayRemove(caller: Role, target: Role): boolean {
  return caller === 'owner' || (caller === 'admin' && target === 'member')
}

// A box's no-access list: the Organization group /boxes/<box id>/blocked.
// An Owner or an Admin puts a person on it. For that person the box is gone:
// no list shows it and every box route answers 404, as for a box that does
// not exist. An Owner is never on it (routes/boxes.ts refuses).
export const blockedPath = (boxId: string) => `boxes/${boxId}/blocked`

export async function blockedFrom(
  dir: AccountsDirectory,
  accountId: string,
  boxId: string,
  uid: string | undefined
): Promise<boolean> {
  if (!uid) return true
  return dir.inGroup(accountId, uid, blockedPath(boxId))
}

// authorize() for one box: also 404 when the person is on its no-access
// list. Use it on every route that names a box.
export async function authorizeBox(
  dir: AccountsDirectory,
  identity: Identity,
  accountId: string,
  boxId: string,
  permission: Permission
): Promise<Role> {
  const role = await authorize(dir, identity, accountId, permission)
  if (
    role !== 'owner' &&
    (await blockedFrom(dir, accountId, boxId, identity.uid))
  )
    throw new HttpError(404, 'not found')
  return role
}

// Who may put whom on a box's no-access list. Nobody blocks an Owner, so an
// account always keeps a person who can open every box. An Admin blocks
// Users only, and never changes their own entry.
export function mayBlock(caller: Role, target: Role, self: boolean): boolean {
  if (target === 'owner' || self) return false
  return caller === 'owner' || (caller === 'admin' && target === 'member')
}
