// The box connector contract, version 1 (24 November 2026: one
// standard way for the console to put settings, names, users, telemetry and
// the agent picture on a box, fast). The console writes a wanted state per
// box; the connector on the box applies it through stock OpenClaw and
// reports what the box really has.
//
// This list is the whole contract. The connector applies only these fields,
// so a console change can never reach the box's shell, files or keys. A new
// field is a new contract version and a reviewed connector release.
//
// Owner:
//   user      the customer may change it in the box or in the console; the
//             last change wins, and a change in the box becomes the new
//             wanted value (the user config rule: users own their config).
//   platform  the console keeps it, because security or billing needs it;
//             the box reports drift and the connector puts it back. Not
//             settable from a customer route.
import sprites from '../../src/components/mascots.json'

export const CONTRACT_VERSION = 1

type Owner = 'user' | 'platform'

type PictureValue =
  | { source: 'mascot'; mascot: string }
  | { source: 'custom'; sha256: string; type: ImageType; bytes: number }

type ImageType = 'image/png' | 'image/jpeg' | 'image/webp'

// A box may also report a picture the console cannot copy: a web address,
// an emoji, or none. The console then draws its own fallback.
type ReportedPicture =
  | PictureValue
  | { source: 'remote' }
  | { source: 'emoji'; emoji: string }
  | { source: 'none' }

export type Fields = {
  'agent.picture'?: PictureValue
  'agent.name'?: string
  'update.channel'?: 'stable' | 'beta' | 'dev'
  'update.auto'?: boolean
  'telemetry.metrics'?: boolean
}
export type FieldName = keyof Fields

export type ReportedFields = Omit<Fields, 'agent.picture'> & {
  'agent.picture'?: ReportedPicture
}

type FieldResult = 'applied' | 'kept' | 'failed'

type Status = {
  openclaw: string
  connector: string
  observed_at?: number
}

const MASCOTS = new Set(Object.keys(sprites))
const IMAGE_TYPES = new Set<string>(['image/png', 'image/jpeg', 'image/webp'])
// The console takes uploads up to 512 KiB (OpenClaw's own profile picture
// limit, MAX_USER_PROFILE_AVATAR_BYTES). OpenClaw accepts 2 MiB from the box.
const MAX_CONSOLE_PICTURE_BYTES = 512 * 1024
const MAX_BOX_PICTURE_BYTES = 2 * 1024 * 1024
const SHA256 = /^[0-9a-f]{64}$/
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/
// OpenClaw sanitises identity lines; the console keeps names short and
// without control characters or line breaks.
const NAME = /^[^\p{Cc}\p{Zl}\p{Zp}]{1,64}$/u

export class ContractError extends Error {}

type Rule = {
  owner: Owner
  check: (v: unknown, from: 'console' | 'box') => boolean
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function keysAre(v: Record<string, unknown>, keys: string[]): boolean {
  const own = Object.keys(v)
  return own.length === keys.length && keys.every((k) => own.includes(k))
}

function picture(v: unknown, from: 'console' | 'box'): boolean {
  if (!isObject(v)) return false
  switch (v.source) {
    case 'mascot':
      return keysAre(v, ['source', 'mascot']) && MASCOTS.has(v.mascot as string)
    case 'custom':
      return (
        keysAre(v, ['source', 'sha256', 'type', 'bytes']) &&
        typeof v.sha256 === 'string' &&
        SHA256.test(v.sha256) &&
        IMAGE_TYPES.has(v.type as string) &&
        Number.isInteger(v.bytes) &&
        (v.bytes as number) > 0 &&
        (v.bytes as number) <=
          (from === 'console'
            ? MAX_CONSOLE_PICTURE_BYTES
            : MAX_BOX_PICTURE_BYTES)
      )
    case 'remote':
    case 'none':
      return from === 'box' && keysAre(v, ['source'])
    case 'emoji':
      return (
        from === 'box' &&
        keysAre(v, ['source', 'emoji']) &&
        typeof v.emoji === 'string' &&
        v.emoji.length > 0 &&
        v.emoji.length <= 16
      )
    default:
      return false
  }
}

export const FIELDS: Record<FieldName, Rule> = {
  'agent.picture': { owner: 'user', check: picture },
  'agent.name': {
    owner: 'user',
    check: (v) => typeof v === 'string' && v.trim() === v && NAME.test(v),
  },
  // The box's plan sets the release channel; the gateway role keeps it
  // (openclaw_gateway_enforced_settings), so it is never the user's.
  'update.channel': {
    owner: 'platform',
    check: (v) => v === 'stable' || v === 'beta' || v === 'dev',
  },
  'update.auto': { owner: 'user', check: (v) => typeof v === 'boolean' },
  'telemetry.metrics': {
    owner: 'platform',
    check: (v) => typeof v === 'boolean',
  },
}

export function ownerOf(name: FieldName): Owner {
  return FIELDS[name].owner
}

function isField(name: string): name is FieldName {
  return Object.prototype.hasOwnProperty.call(FIELDS, name)
}

// A change from a console route: field -> value, or null to drop the
// console's wish ("no opinion"). Unknown fields and bad values are refused
// whole, so a change never applies in part.
export function parseChange(
  input: unknown
): Partial<Record<FieldName, Fields[FieldName] | null>> {
  if (!isObject(input) || Object.keys(input).length === 0)
    throw new ContractError('fields must be a non-empty object')
  const out: Partial<Record<FieldName, Fields[FieldName] | null>> = {}
  for (const [name, value] of Object.entries(input)) {
    if (!isField(name)) throw new ContractError(`unknown field ${name}`)
    if (value !== null && !FIELDS[name].check(value, 'console'))
      throw new ContractError(`bad value for ${name}`)
    out[name] = value as Fields[FieldName] | null
  }
  return out
}

export type Report = {
  contract: number
  applied_version: number
  fields: ReportedFields
  results: Partial<Record<FieldName, FieldResult>>
  status: Status
}

const RESULTS = new Set(['applied', 'kept', 'failed'])

// A report from the connector. Fields the box does not know are left out;
// a field outside the contract is refused, so a box cannot fill the
// console's tables with anything else.
export function parseReport(input: unknown): Report {
  if (!isObject(input)) throw new ContractError('report must be an object')
  if (
    !keysAre(input, [
      'contract',
      'applied_version',
      'fields',
      'results',
      'status',
    ])
  )
    throw new ContractError('report has the wrong keys')
  if (input.contract !== CONTRACT_VERSION)
    throw new ContractError('unknown contract version')
  const applied = input.applied_version
  if (!Number.isSafeInteger(applied) || (applied as number) < 0)
    throw new ContractError('bad applied_version')
  const { fields, results, status } = input
  if (!isObject(fields) || !isObject(results) || !isObject(status))
    throw new ContractError('report parts must be objects')
  for (const [name, value] of Object.entries(fields)) {
    if (!isField(name) || !FIELDS[name].check(value, 'box'))
      throw new ContractError(`bad reported field ${name}`)
  }
  for (const [name, value] of Object.entries(results)) {
    if (!isField(name) || !RESULTS.has(value as string))
      throw new ContractError(`bad result for ${name}`)
  }
  if (
    !keysAre(status, [
      'openclaw',
      'connector',
      ...('observed_at' in status ? ['observed_at'] : []),
    ]) ||
    typeof status.openclaw !== 'string' ||
    typeof status.connector !== 'string' ||
    !VERSION.test(status.openclaw) ||
    !VERSION.test(status.connector) ||
    (status.observed_at !== undefined &&
      (typeof status.observed_at !== 'number' ||
        !Number.isSafeInteger(status.observed_at) ||
        status.observed_at < 1))
  )
    throw new ContractError('bad status')
  return {
    contract: CONTRACT_VERSION,
    applied_version: applied as number,
    fields: fields as ReportedFields,
    results: results as Report['results'],
    status: {
      openclaw: status.openclaw,
      connector: status.connector,
      ...(typeof status.observed_at === 'number'
        ? { observed_at: status.observed_at }
        : {}),
    },
  }
}
