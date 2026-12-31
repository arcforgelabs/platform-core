import { FIELDS } from '../connector/contract'
import { readCustomize, type CustomizeContext } from './inventory'

type Target = Parameters<typeof readCustomize>[1]
type Settings = {
  model?: string
  voice?: string
  avatar?: string
  tools?: string[]
  skills?: string[]
}
export type AgentProfile = {
  picture?: string
  name: string
  defaults?: Settings
  overrides?: Settings
}
type Manifest = Settings & { name?: string; plugins?: string[] }
const fields = ['model', 'voice', 'avatar', 'tools', 'skills'] as const
export const ref = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/

function validList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 100 &&
    new Set(value).size === value.length &&
    value.every((item) => typeof item === 'string' && ref.test(item))
  )
}

// Portable references only. No files, workspace content, provider keys,
// executable instructions, or embedded source or destination identifiers.
export function importTemplate(
  type: string,
  bytes: Uint8Array
): Manifest | null {
  if (type !== 'application/json' || bytes.byteLength > 16384) return null
  try {
    const obj = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
    )
    if (
      !obj ||
      obj.version !== 1 ||
      Object.keys(obj).some(
        (k) => !['version', 'name', ...fields, 'plugins'].includes(k)
      )
    )
      return null
    const result: Manifest = {}
    if ('name' in obj) {
      if (!FIELDS['agent.name'].check(obj.name, 'console')) return null
      result.name = obj.name
    }
    for (const k of [...fields, 'plugins'] as const) {
      if (!(k in obj)) continue
      if (k === 'tools' || k === 'skills' || k === 'plugins') {
        if (!validList(obj[k])) return null
        result[k] = [...obj[k]].sort()
      } else {
        if (typeof obj[k] !== 'string' || !ref.test(obj[k])) return null
        result[k] = obj[k]
      }
    }
    return Object.keys(result).length ? result : null
  } catch {
    return null
  }
}

// Exports contain reviewed catalogue references only. Omit free text such as
// names and workshop notes even if it was accepted for local use.
export function exportTemplate(
  profile: AgentProfile,
  publicIds: ReadonlySet<string>
) {
  const out: Settings = {}
  for (const k of fields) {
    const v = profile.overrides?.[k]
    if (k === 'skills' || k === 'tools') {
      if (
        Array.isArray(v) &&
        validList(v) &&
        v.every((id) => publicIds.has(id))
      )
        out[k] = [...v].sort()
    } else if (typeof v === 'string' && ref.test(v) && publicIds.has(v))
      out[k] = v
  }
  return Object.keys(out).length ? JSON.stringify({ version: 1, ...out }) : null
}

export async function previewTemplate(
  ctx: CustomizeContext,
  target: Target,
  expectedRevision: string,
  mediaType: string,
  bytes: Uint8Array
) {
  const view = readCustomize(ctx, target)
  if (!view.ok) return view
  if (!view.profile || view.profile.stale)
    return { ok: false, code: 'unavailable' } as const
  if (!view.canDraftName) return { ok: false, code: 'denied' } as const
  if (expectedRevision !== view.profile.revision)
    return {
      ok: false,
      code: 'conflict',
      currentRevision: view.profile.revision,
    } as const
  const manifest = importTemplate(mediaType, bytes)
  if (!manifest) return { ok: false, code: 'invalid' } as const
  const { name, defaults, overrides } = view.profile.data
  const changes = []
  if (manifest.name !== undefined && manifest.name !== name)
    changes.push({ field: 'name', before: name, after: manifest.name })
  for (const field of fields) {
    const before = overrides?.[field] ?? defaults?.[field] ?? null
    const after = manifest[field]
    if (
      after !== undefined &&
      JSON.stringify(Array.isArray(before) ? [...before].sort() : before) !==
        JSON.stringify(after)
    )
      changes.push({ field, before, after })
  }
  const requiredPlugins = (manifest.plugins ?? []).filter(
    (id) =>
      !view.plugins ||
      view.plugins.stale ||
      !view.plugins.data.some(
        (p) =>
          p.id === id &&
          p.enabled &&
          p.status === 'loaded' &&
          p.restartRequired === false
      )
  )
  const unavailableSkills = (manifest.skills ?? []).filter(
    (id) =>
      !view.skills ||
      view.skills.stale ||
      !view.skills.data.some(
        (s) => s.id === id && s.eligible && s.missingRequirements === 0
      )
  )
  const content = JSON.stringify({ version: 1, ...manifest })
  const digest = await contentDigest(content)
  return {
    ok: true,
    accountId: ctx.accountId,
    actorId: ctx.actorId,
    target: view.target,
    expectedRevision,
    digest,
    content,
    changes,
    requiredPlugins,
    unavailableSkills,
    affectedAgents: requiredPlugins.length
      ? ctx
          .inventory!.agents.filter(
            (a) =>
              a.computerId === target.computerId &&
              a.gatewayId === target.gatewayId &&
              a.generation === target.generation
          )
          .map((a) => a.agentId)
      : [],
    canPublish: false,
  } as const
}

export async function contentDigest(content: string) {
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
    ),
    (b) => b.toString(16).padStart(2, '0')
  ).join('')
  return digest
}
