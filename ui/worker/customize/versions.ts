import { readCustomize, type CustomizeContext } from './inventory'
import { previewTemplate, contentDigest, ref } from './templates'

type Target = Parameters<typeof readCustomize>[1]
type Key = ReturnType<typeof versionScope>
export type VersionStorage = {
  append(
    key: Key,
    previous: number,
    entry: { base: string; content: string; digest: string; createdAt: number }
  ): Promise<{ version: number } | null>
  readVersion(
    key: Key,
    version: number
  ): Promise<{ digest: string; content: string } | null>
}
// Keep the actor and full target in every query, even on the scoped DB.
// Immutable versions retain the previous content. Restoring requires a
// new preview against the current target before any publication.
export async function saveVersion(
  db: VersionStorage,
  ctx: CustomizeContext,
  target: Target,
  base: string,
  documentId: string,
  previous: number,
  source:
    | { kind: 'template'; mediaType: string; bytes: Uint8Array }
    | { kind: 'workshop'; notes: string }
) {
  if (
    !ref.test(documentId) ||
    !Number.isSafeInteger(previous) ||
    previous < 0 ||
    previous >= 2147483647
  )
    return { ok: false, code: 'invalid' } as const
  const view = readCustomize(ctx, target)
  if (!view.ok) return view
  if (!view.canDraftName || !view.profile)
    return { ok: false, code: 'denied' } as const
  if (base !== view.profile.revision)
    return {
      ok: false,
      code: 'conflict',
      currentRevision: view.profile.revision,
    } as const
  let content: string
  if (source.kind === 'template') {
    const plan = await previewTemplate(
      ctx,
      target,
      base,
      source.mediaType,
      source.bytes
    )
    if (!plan.ok) return plan
    content = plan.content
  } else {
    if (
      source.kind !== 'workshop' ||
      typeof source.notes !== 'string' ||
      !source.notes.trim() ||
      source.notes.length > 8192
    )
      return { ok: false, code: 'invalid' } as const
    content = source.notes
  }
  const digest = await contentDigest(content)
  const t = view.target
  const stored = await db.append(
    versionScope(ctx, t, source.kind, documentId),
    previous,
    { base, digest, content, createdAt: ctx.now }
  )
  return stored
    ? ({ ok: true, version: stored.version, digest } as const)
    : ({ ok: false, code: 'conflict' } as const)
}

function versionScope(
  ctx: CustomizeContext,
  t: Target,
  kind: 'template' | 'workshop',
  documentId: string
) {
  const key = [
    ctx.accountId,
    ctx.actorId,
    t.computerId,
    t.gatewayId,
    t.generation,
    t.agentId,
    t.upstreamAgentId,
    kind,
    documentId,
  ]
  return key as readonly (string | number)[]
}
export async function restoreDraft(
  db: VersionStorage,
  ctx: CustomizeContext,
  target: Target,
  kind: 'template' | 'workshop',
  documentId: string,
  version: number
) {
  const view = readCustomize(ctx, target)
  if (!view.ok) return view
  if (!view.canDraftName || !view.profile)
    return { ok: false, code: 'denied' } as const
  if (
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !ref.test(documentId) ||
    !['template', 'workshop'].includes(kind)
  )
    return { ok: false, code: 'invalid' } as const
  const row = await db.readVersion(
    versionScope(ctx, view.target, kind, documentId),
    version
  )
  if (!row || (await contentDigest(row.content)) !== row.digest)
    return { ok: false, code: 'not_found' } as const
  if (kind === 'workshop')
    return { ok: true, notes: row.content, version } as const
  return previewTemplate(
    ctx,
    target,
    view.profile.revision,
    'application/json',
    new TextEncoder().encode(row.content)
  )
}
