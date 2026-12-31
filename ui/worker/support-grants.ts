// Staff support grants: the one record shape for every Arc Forge staff
// permission on a customer account or box (docs/support-access.md).
//
// Two lanes:
//   mirror = what the customer sees: console view, or the same permissions
//            as a box or account role. Every action names the staff person.
//   deep   = what no customer role has: support shell and root on one box.
// Four sources (keys):
//   customer   = a box Owner or Admin grants it until a date.
//   standing   = the customer's on-until-off setting (never the deep lane).
//   self       = a staff self-grant for deep support, one YubiKey-approved
//                gateway job per session.
//   breakglass = emergency access with no customer grant, opened only by a
//                YubiKey-approved gateway job, 4 hours at most.
// Narrow by default: a grant names one level and one scope. A grant goes to
// a support role; the role goes to named staff people, who use their own
// Arc Forge sign-in. There is no shared support account.
//
// This file is pure: it validates records and decides alarms. It reads and
// writes nothing. Storage, doors and timers are separate changes.

export type Lane = 'mirror' | 'deep'

export type Level =
  | 'console.view'
  | 'box.user'
  | 'box.admin'
  | 'account.admin'
  | 'account.owner'
  | 'box.shell'
  | 'box.root'

export type Source = 'customer' | 'standing' | 'self' | 'breakglass'

export type Scope =
  | { kind: 'account'; account: string }
  | { kind: 'box'; account: string; box: string }

// How the grant was approved. A self-grant or a breakglass needs the
// gateway job that a human approved with a YubiKey touch. A customer or
// standing grant names the customer person who set it.
export type Approval =
  | { kind: 'customer'; uid: string }
  | { kind: 'staff-console'; uid: string }
  | { kind: 'yubikey-job'; job: string; approver: string }

export type Alarm = 'critical' | 'email' | 'log'

export type Grant = {
  lane: Lane
  level: Level
  scope: Scope
  source: Source
  // The support role that holds the grant (a group of named staff).
  role: string
  // Named staff people. Required for self and breakglass: only the person
  // who asked. Empty for customer and standing grants: every member of the
  // role.
  holders: string[]
  // ISO time. null only for standing access.
  until: string | null
  at: string
  reason: string
  approval: Approval
}

export const LEVELS: Record<Level, { lane: Lane; scope: Scope['kind'] }> = {
  'console.view': { lane: 'mirror', scope: 'account' },
  'box.user': { lane: 'mirror', scope: 'box' },
  'box.admin': { lane: 'mirror', scope: 'box' },
  'account.admin': { lane: 'mirror', scope: 'account' },
  'account.owner': { lane: 'mirror', scope: 'account' },
  'box.shell': { lane: 'deep', scope: 'box' },
  'box.root': { lane: 'deep', scope: 'box' },
}

const HOUR = 3600 * 1000
// The longest grant for each source. Standing has no end.
export const MAX_MS: Record<Exclude<Source, 'standing'>, number> = {
  customer: 7 * 24 * HOUR,
  self: 8 * HOUR,
  breakglass: 4 * HOUR,
}

// The support roles. A role is a group of named staff in the Arc Forge
// account; a grant names the role, never a shared account.
export const ROLES = ['support', 'support-deep'] as const

const ACCOUNT = /^c[0-9a-hjkmnp-tv-z]{5}$/
const BOX = /^[bc][0-9a-hjkmnp-tv-z]{5}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// A real UTC time in the one form toISOString writes. An impossible time
// (hour 99, 30 February) parses to NaN or rolls over, so it fails here.
function time(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const t = Date.parse(value)
  return Number.isFinite(t) && new Date(t).toISOString() === value ? t : null
}

function text(value: unknown, pattern: RegExp): boolean {
  return typeof value === 'string' && pattern.test(value)
}

// Which sources may give which level. Root and whole-account Owner never
// come from a standing setting. The deep lane is never standing.
const SOURCES: Record<Level, readonly Source[]> = {
  'console.view': ['customer', 'standing', 'breakglass'],
  'box.user': ['customer', 'standing', 'breakglass'],
  'box.admin': ['customer', 'standing', 'breakglass'],
  'account.admin': ['customer', 'standing', 'breakglass'],
  'account.owner': ['customer', 'breakglass'],
  'box.shell': ['customer', 'self', 'breakglass'],
  'box.root': ['self', 'breakglass'],
}

export class GrantError extends Error {}

function fail(message: string): never {
  throw new GrantError(message)
}

// Check one grant record, as read from JSON. Throws GrantError with the
// first problem; returns the record unchanged when its shape and limits are
// valid. It does not say whether the grant is still open: use isOpen.
// Who may ask (a staff Admin for a breakglass) is checked by the caller.
export function checkGrant(g: Grant, now = Date.now()): Grant {
  if (!Object.prototype.hasOwnProperty.call(LEVELS, g.level))
    fail('unknown level')
  const level = LEVELS[g.level]
  if (g.lane !== level.lane) fail('the level is not in this lane')
  if (g.scope?.kind !== level.scope)
    fail(`the level needs ${level.scope} scope`)
  if (!text(g.scope.account, ACCOUNT)) fail('invalid account id')
  if (g.scope.kind === 'box' && !text(g.scope.box, BOX)) fail('invalid box id')
  if (!SOURCES[g.level].includes(g.source as Source))
    fail(`a ${g.source} grant cannot give ${g.level}`)
  if (!(ROLES as readonly string[]).includes(g.role)) fail('unknown role')
  if (g.lane === 'deep' && g.role !== 'support-deep')
    fail('the deep lane needs the support-deep role')
  const reason = typeof g.reason === 'string' ? g.reason.trim() : ''
  if (reason.length < 1 || reason.length > 500) fail('give a reason')
  const at = time(g.at) ?? fail('invalid start time')
  if (at > now + 60 * 1000) fail('the start time is in the future')

  if (!Array.isArray(g.holders) || g.holders.some((h) => !text(h, UUID)))
    fail('invalid holders')
  const personal = g.source === 'self' || g.source === 'breakglass'
  if (personal && g.holders.length !== 1)
    fail('a self-grant or breakglass names exactly the person who asked')
  if (!personal && g.holders.length !== 0)
    fail('a customer grant goes to the role, not to named people')

  // Who approves each source: a customer for a customer grant; a customer,
  // or staff in Citadel, for standing access; a YubiKey-approved gateway
  // job for a self-grant or a breakglass.
  const a = g.approval as Partial<Record<string, unknown>> | undefined
  const kinds: Record<Source, readonly Approval['kind'][]> = {
    customer: ['customer'],
    standing: ['customer', 'staff-console'],
    self: ['yubikey-job'],
    breakglass: ['yubikey-job'],
  }
  if (!a || !kinds[g.source].includes(a.kind as Approval['kind']))
    fail(personal ? 'needs a YubiKey-approved gateway job' : 'invalid approval')
  if (
    a.kind === 'yubikey-job'
      ? !text(a.job, UUID) || !text(a.approver, UUID)
      : !text(a.uid, UUID)
  )
    fail('invalid approval')

  if (g.source === 'standing') {
    if (g.until !== null) fail('standing access has no end')
  } else {
    const until = time(g.until) ?? fail('needs an end time')
    if (until <= at) fail('the end is before the start')
    if (until - at > MAX_MS[g.source]) fail('the grant is too long')
  }
  return g
}

// Whether the grant is in force at `now`.
export function isOpen(g: Grant, now = Date.now()): boolean {
  const at = time(g.at)
  if (at === null || at > now) return false
  if (g.until === null) return true
  const until = time(g.until)
  return until !== null && until > now
}

// The caller verifies the Staff sign-in and loads a live, approved job
// independently of the grant. Never populate this context from request JSON.
// Matching records do not consume an approval or open a session.
export type AttendedJob = {
  staff: string
  job: string
  account: string
  box: string
  level: 'box.shell' | 'box.root'
}

// One Staff identity can request support across boxes. Each self-grant
// must still match the current job, its exact target and its privilege.
export function checkAttendedGrant(
  grant: Grant,
  approved: AttendedJob,
  now = Date.now()
): Grant {
  checkGrant(grant, now)
  if (
    grant.source !== 'self' ||
    grant.scope.kind !== 'box' ||
    grant.approval.kind !== 'yubikey-job'
  )
    fail('expected an attended self-grant')
  if (
    grant.holders[0] !== approved.staff ||
    grant.approval.approver !== approved.staff ||
    grant.approval.job !== approved.job
  )
    fail('the Staff identity or approved job differs')
  if (
    grant.scope.account !== approved.account ||
    grant.scope.box !== approved.box ||
    grant.level !== approved.level
  )
    fail('the approved target or level differs')
  if (!Number.isFinite(now) || !isOpen(grant, now))
    fail('the attended grant is not open')
  return grant
}

// Private adapters supply independently authenticated records. This module
// never accepts a connection, issues a credential or authenticates a report.
export type AttendedTarget = AttendedJob & {
  instance: string
  boot: string
}

export type AttendedObservation = AttendedTarget & {
  observedAt: number
  grantActive: boolean
  connected: boolean
}

// Use the durable job's original start time on each call, including after
// a reconnect. An installation or a sign-in is not an open receipt.
export function attendedStatus(
  grant: Grant,
  job: AttendedTarget & { closeRequestedAt: number | null },
  observed: AttendedObservation | null,
  now = Date.now()
): 'open' | 'close-required' | 'closed' | 'unverified' {
  const started = time(grant.at)
  if (started === null || !Number.isSafeInteger(now) || now < started)
    return 'unverified'
  // Recheck the original grant at its start. Expiry must still permit a
  // shutdown report, but never serves as evidence that a session stopped.
  checkAttendedGrant(grant, job, started)
  if (
    !observed ||
    !text(job.instance, UUID) ||
    !text(job.boot, UUID) ||
    job.instance === '00000000-0000-0000-0000-000000000000' ||
    job.boot === '00000000-0000-0000-0000-000000000000' ||
    observed.instance !== job.instance ||
    observed.boot !== job.boot ||
    observed.account !== job.account ||
    observed.box !== job.box ||
    observed.staff !== job.staff ||
    observed.job !== job.job ||
    observed.level !== job.level ||
    !Number.isSafeInteger(observed.observedAt) ||
    observed.observedAt < started ||
    observed.observedAt > now ||
    now - observed.observedAt > 30_000 ||
    typeof observed.grantActive !== 'boolean' ||
    typeof observed.connected !== 'boolean'
  )
    return 'unverified'
  const closing = job.closeRequestedAt
  if (
    closing !== null &&
    (!Number.isSafeInteger(closing) || closing < started || closing > now)
  )
    return 'unverified'
  if (!observed.grantActive && !observed.connected) {
    const cutoff = closing ?? Math.min(time(grant.until)!, started + 2 * HOUR)
    return observed.observedAt >= cutoff ? 'closed' : 'unverified'
  }
  if (
    closing !== null ||
    !observed.grantActive ||
    !observed.connected ||
    !isOpen(grant, now) ||
    now - started >= 2 * HOUR
  )
    return 'close-required'
  return 'open'
}

// What the grant must alarm. Breakglass, whole-account access and root
// always page, even on purpose: they must never become normal work. A door
// into a box emails the account's Owners, so a grant they did not make is
// seen. Console view is logged.
export function alarmFor(g: Pick<Grant, 'level' | 'source'>): Alarm {
  if (g.source === 'breakglass') return 'critical'
  if (
    g.level === 'account.admin' ||
    g.level === 'account.owner' ||
    g.level === 'box.root'
  )
    return 'critical'
  if (g.level === 'console.view') return 'log'
  return 'email'
}

// The customer's standing access setting: one big switch for the whole
// account, and an on or off override per box.
export type StandingSetting = {
  all: boolean
  boxes: Record<string, boolean>
}

export function standingFor(s: StandingSetting | null, box: string): boolean {
  if (!s) return false
  const own = s.boxes[box]
  return typeof own === 'boolean' ? own : s.all
}

// The big switch: every box on or every box off, with no overrides left.
export function standingAll(on: boolean): StandingSetting {
  return { all: on, boxes: {} }
}

// Extra security for chosen accounts: a wait before a breakglass opens.
// The standard is no wait (24 Nov 2026).
export const MAX_DELAY_MINUTES = 24 * 60

export function breakglassDelayMs(minutes: number | null | undefined): number {
  if (minutes == null) return 0
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_DELAY_MINUTES)
    throw new GrantError('invalid breakglass wait')
  return minutes * 60 * 1000
}

// The levels a customer may set at each scope.
// Secure Shell stays with the existing support_grant dialog (routes/support.ts).
export const BOX_LEVELS: readonly Level[] = ['box.user', 'box.admin']
export const ACCOUNT_LEVELS: readonly Level[] = [
  'console.view',
  'account.admin',
  'account.owner',
]

// ---- Stored customer grants ----
// Keycloak keeps a customer or standing grant as one attribute value,
// support_grants, on the box group (box scope) or on the Organization
// (account scope). Keycloak 26.8.1 refuses an attribute value longer than
// 255 characters (proved 24 Nov 2026), so a grant is one short line:
//   1|level|source|until|at|approver uid|reason
// The scope comes from where the value is stored. Self-grants and
// breakglass are never stored here: the console can write these
// attributes, so the gateway ignores any other source in them.
export const STORED_SOURCES = ['customer', 'standing'] as const
export const REASON_MAX = 100
export const VALUE_MAX = 255

export function encodeGrant(g: Grant): string {
  if (!(STORED_SOURCES as readonly string[]).includes(g.source))
    throw new GrantError('only customer and standing grants are stored')
  if (g.approval.kind === 'yubikey-job')
    throw new GrantError('invalid approval')
  const reason = g.reason.trim()
  if (reason.length > REASON_MAX) throw new GrantError('the reason is too long')
  const value = [
    '1',
    g.level,
    g.source,
    g.until ?? '',
    g.at,
    g.approval.uid,
    reason,
  ].join('|')
  if (value.length > VALUE_MAX) throw new GrantError('the grant is too long')
  return value
}

// One stored value back to a checked grant. A value that does not decode
// or does not pass checkGrant is refused, never half-read.
export function decodeGrant(
  value: string,
  scope: Scope,
  now = Date.now()
): Grant {
  if (typeof value !== 'string' || value.length > VALUE_MAX)
    throw new GrantError('invalid stored grant')
  const parts = value.split('|')
  if (parts.length < 7 || parts[0] !== '1')
    throw new GrantError('invalid stored grant')
  const [, level, source, until, at, uid] = parts
  const reason = parts.slice(6).join('|')
  if (!(STORED_SOURCES as readonly string[]).includes(source))
    throw new GrantError('invalid stored grant')
  // Only the mirror levels a customer may set at this scope are stored.
  // A deep-lane line (box.shell) is refused even with a customer source.
  const stored = scope.kind === 'box' ? BOX_LEVELS : ACCOUNT_LEVELS
  if (!stored.includes(level as Level))
    throw new GrantError('invalid stored grant')
  const lvl = level as Level
  const grant: Grant = {
    lane: LEVELS[lvl].lane,
    level: lvl,
    scope,
    source: source as Source,
    role: LEVELS[lvl].lane === 'deep' ? 'support-deep' : 'support',
    holders: [],
    until: until === '' ? null : until,
    at,
    reason,
    approval: { kind: 'customer', uid },
  }
  return checkGrant(grant, now)
}
