// Citadel staff roles: who may do which staff action on a customer account.
// Like authz.ts, roles are read live from Keycloak on every call; the UI only
// hides buttons. Two roles, both inside the Arc Forge account
// (STAFF_ACCOUNT_ID):
//   admin   = an Owner of the Arc Forge account: every staff action.
//   support = a member of its staff/support group: read accounts, invites,
//             tickets and support-access asks. A Support person is not an
//             Admin of the Arc Forge account, so they get no box of ours.
// A big action (it makes an account, builds a box, removes a person or
// waives money) also needs a step-up: the request must come through the
// step-up Access app (path /api/staff/high, a fresh sign-in with a security
// key, 15 minutes; tofu/console/step-up.tf). index.ts sets identity.stepUp.
import type { Identity } from './access'
import { HttpError } from './authz'
import type { AccountsDirectory } from './keycloak'

export type StaffRole = 'admin' | 'support'

export type StaffAction =
  | 'staff.read'
  | 'staff.invite'
  | 'staff.access.ask'
  | 'staff.roles'
  | 'staff.support.manage'
  | 'staff.grants.read'
  | 'staff.remove'
  | 'staff.accounts.create'
  | 'staff.boxes.build'
  | 'staff.boxes.requests.read'
  | 'staff.boxes.requests.create'
  | 'staff.grants'
  | 'staff.accounts.rename'
  | 'staff.tickets'

// The Arc Forge account group that holds the Support role.
export const SUPPORT_GROUP = 'staff/support'

// The path prefix of the step-up Access app.
export const STEP_UP_PREFIX = '/api/staff/high/'

// The step-up lasts 15 minutes from the Keycloak sign-in (auth_time), with
// one minute for clocks that differ.
const STEP_UP_SECONDS = 15 * 60
const SKEW_SECONDS = 60

export function stepUpFresh(identity: Identity, now = Date.now()): boolean {
  const t = identity.authTime
  if (!t || !identity.amr?.includes('hwk')) return false
  const age = now / 1000 - t
  return age >= -SKEW_SECONDS && age <= STEP_UP_SECONDS + SKEW_SECONDS
}

const MATRIX: Record<
  StaffAction,
  { roles: readonly StaffRole[]; stepUp: boolean }
> = {
  'staff.read': { roles: ['admin', 'support'], stepUp: false },
  'staff.invite': { roles: ['admin', 'support'], stepUp: false },
  'staff.access.ask': { roles: ['admin', 'support'], stepUp: false },
  'staff.roles': { roles: ['admin'], stepUp: true },
  'staff.grants.read': { roles: ['admin'], stepUp: false },
  'staff.support.manage': { roles: ['admin'], stepUp: true },
  'staff.remove': { roles: ['admin'], stepUp: true },
  'staff.accounts.create': { roles: ['admin'], stepUp: true },
  'staff.accounts.rename': { roles: ['admin'], stepUp: false },
  'staff.boxes.requests.read': { roles: ['admin'], stepUp: false },
  'staff.boxes.requests.create': { roles: ['admin'], stepUp: false },
  'staff.boxes.build': { roles: ['admin'], stepUp: true },
  'staff.grants': { roles: ['admin'], stepUp: true },
  // Read and answer every account's support tickets (routes/tickets.ts).
  'staff.tickets': { roles: ['admin', 'support'], stepUp: false },
}

export function staffAllowed(role: StaffRole, action: StaffAction): boolean {
  return MATRIX[action].roles.includes(role)
}

export function needsStepUp(action: StaffAction): boolean {
  return MATRIX[action].stepUp
}

export async function staffRoleOf(
  dir: AccountsDirectory,
  staffAccount: string,
  uid: string
): Promise<StaffRole | null> {
  if (!uid) return null
  const role = await dir.roleOf(staffAccount, uid)
  if (role === 'owner') return 'admin'
  if (!role) return null
  return (await dir.inGroup(staffAccount, uid, SUPPORT_GROUP))
    ? 'support'
    : null
}

// 404 for anyone who is not staff (an outsider must not learn the route),
// 403 when the staff role lacks the action, and 403 "step-up needed" when a
// big action did not come through the step-up app with a security key.
export async function authorizeStaff(
  dir: AccountsDirectory | null,
  staffAccount: string | undefined,
  identity: Identity,
  action: StaffAction
): Promise<StaffRole> {
  if (!dir || !staffAccount) throw new HttpError(404, 'not found')
  const role = await staffRoleOf(dir, staffAccount, identity.uid)
  if (!role) throw new HttpError(404, 'not found')
  if (!staffAllowed(role, action)) throw new HttpError(403, 'forbidden')
  if (needsStepUp(action) && !identity.stepUp)
    throw new HttpError(403, 'step-up needed')
  return role
}
