import { resolveAgentOpen, visibleAgents } from '../gateways/inventory'
import { permits, type Access } from '../pg/access'
import { json, type Route, type RouteContext } from '../routes/context'
import { loadCustomizeContext } from './connector'
import type { CustomizeContext } from './inventory'
import { signedReader, type SignedSource } from './signed'
import { previewTemplate, exportTemplate } from './templates'
import { saveVersion, restoreDraft, type VersionStorage } from './versions'

type Read = Parameters<typeof resolveAgentOpen>[0]
type Target = Parameters<typeof resolveAgentOpen>[1]
type Scope = Omit<CustomizeContext, 'reports'>
type Services = {
  enabled: (accountId: string) => boolean
  // Authoritative, current decisions after membership validation. Never
  // substitute a shadow comparison or accept these from request data.
  grants: (
    identity: RouteContext['identity'],
    accountId: string
  ) => Promise<readonly Access[]>
  inventory: (access: Access) => Promise<Read['inventory']>
  source: SignedSource
  // Resolve inside the checked data layer. Each read/append must recheck
  // actor, grant, generation and agent under the same transaction.
  versions?: (
    access: NonNullable<CustomizeContext['access']>,
    target: Target
  ) => VersionStorage | null
  publicIds: ReadonlySet<string>
}

async function scope(
  services: Services,
  identity: RouteContext['identity'],
  accountId: string,
  selected: Target
): Promise<Scope> {
  const actorId = identity.uid
  const hidden: Scope = {
    version: 1,
    enabled: true,
    accountId,
    actorId,
    now: Date.now(),
    inventory: null,
    access: null,
  }
  if (!actorId || !services.enabled(accountId))
    return { ...hidden, enabled: false }
  const grants = await services.grants(identity, accountId)
  const candidates = grants.filter(
    (g) =>
      g.accountId === accountId &&
      g.actorId === actorId &&
      g.computerId === selected.computerId
  )
  const target = { ...selected, actorId, accountId }
  if (candidates.length !== 1 || !permits(candidates[0], target, 'agent.open'))
    return hidden
  const access = candidates[0]
  const inventory = await services.inventory(access)
  const read = {
    enabled: true,
    actorId,
    accountId,
    now: Date.now(),
    grants: [access],
    inventory,
  }
  const resolved = resolveAgentOpen(read, selected)
  if (!('target' in resolved)) return hidden
  const { computerId, gatewayId, generation } = resolved.target
  return {
    ...hidden,
    now: read.now,
    access,
    inventory: {
      version: 1,
      accountId,
      computer: { computerId, gatewayId, generation },
      agents: visibleAgents(read),
    },
  }
}

async function readImport(request: Request) {
  const body = request.body?.getReader()
  if (!body) return null
  const bytes = new Uint8Array(16384)
  let length = 0
  try {
    while (true) {
      const { done, value } = await body.read()
      if (done) return bytes.subarray(0, length)
      if (value.length > bytes.length - length) {
        await body.cancel()
        return null
      }
      bytes.set(value, length)
      length += value.length
    }
  } finally {
    body.releaseLock()
  }
}

function respond(result: { ok: true } | { ok: false; code: string }) {
  if (result.ok) return json(result)
  const code = result.code
  return json(
    result,
    code === 'not_found'
      ? 404
      : code === 'denied'
        ? 403
        : code === 'conflict'
          ? 409
          : code === 'expired'
            ? 403
            : code === 'unavailable'
              ? 503
              : 400
  )
}

// The release lead registers this only behind the authenticated account
// router and its same-origin guards. No runtime mutation is exposed.
export function customizeRoute(services: Services): Route {
  return async (request, { url, identity }) => {
    const match =
      /^\/api\/accounts\/(c[0-9a-hjkmnp-tv-z]{5})\/customize(?:\/(preview|export|versions))?$/.exec(
        url.pathname
      )
    if (!match) return null
    const [, accountId, action] = match
    if (!services.enabled(accountId)) return json({ code: 'not_found' }, 404)
    const saving = action === 'versions' && request.method === 'POST'
    if (saving && request.headers.get('origin') !== url.origin)
      return json({ code: 'denied' }, 403)
    if (request.method !== (action === 'preview' || saving ? 'POST' : 'GET'))
      return json({ code: 'denied' }, 405)
    const q = url.searchParams
    const get = (key: string) => (q.getAll(key).length === 1 ? q.get(key)! : '')
    const selected: Target = {
      scope: 'agent',
      computerId: get('computerId'),
      gatewayId: get('gatewayId'),
      generation: Number(get('generation')),
      agentId: get('agentId'),
      upstreamAgentId: get('upstreamAgentId'),
    }
    if (
      !Number.isSafeInteger(selected.generation) ||
      selected.generation <= 0 ||
      ![
        selected.computerId,
        selected.gatewayId,
        selected.agentId,
        selected.upstreamAgentId,
      ].every((id) => id.length > 0 && id.length <= 256 && id.trim() === id)
    )
      return json({ code: 'invalid' }, 400)
    try {
      let bytes: Uint8Array | null = null
      if (action === 'preview' || saving) {
        if (
          request.headers.get('content-type') !== 'application/json' ||
          !get('expectedRevision')
        )
          return json({ code: 'invalid' }, 400)
        bytes = await readImport(request)
        if (!bytes) return json({ code: 'invalid' }, 400)
      }
      const loaded = await loadCustomizeContext(
        () => scope(services, identity, accountId, selected),
        selected,
        signedReader(services.source)
      )
      if (!loaded.ok) return respond(loaded)
      const { view, context } = loaded
      if (action === 'versions') {
        if (!services.versions || !context.access)
          return json({ code: 'unavailable' }, 503)
        if (!view.canDraftName || !view.profile)
          return json({ code: 'denied' }, 403)
        if (
          get('grantRevision') !== context.access.grantRevision ||
          get('expectedRevision') !== view.profile.revision
        )
          return json(
            { code: 'conflict', currentRevision: view.profile.revision },
            409
          )
        const kind = get('kind')
        const id = get('documentId')
        const version = get('version')
        if (
          (kind !== 'template' && kind !== 'workshop') ||
          !/^\d{1,10}$/.test(version) ||
          !id
        )
          return json({ code: 'invalid' }, 400)
        const store = services.versions(context.access, view.target)
        if (!store) return json({ code: 'unavailable' }, 503)
        if (!saving)
          return respond(
            await restoreDraft(
              store,
              context,
              view.target,
              kind,
              id,
              Number(version)
            )
          )
        if (!bytes) return json({ code: 'invalid' }, 400)
        if (kind === 'template')
          return respond(
            await saveVersion(
              store,
              context,
              view.target,
              view.profile.revision,
              id,
              Number(version),
              { kind, mediaType: 'application/json', bytes }
            )
          )
        let notes: unknown
        try {
          notes = JSON.parse(
            new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
              bytes
            )
          )
        } catch {
          return json({ code: 'invalid' }, 400)
        }
        if (typeof notes !== 'string') return json({ code: 'invalid' }, 400)
        return respond(
          await saveVersion(
            store,
            context,
            view.target,
            view.profile.revision,
            id,
            Number(version),
            { kind, notes }
          )
        )
      }
      if (action === 'export') {
        if (!view.canDraftName || !view.profile)
          return json({ code: 'denied' }, 403)
        const content = exportTemplate(view.profile.data, services.publicIds)
        if (!content) return json({ code: 'unavailable' }, 503)
        return new Response(content, {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Content-Disposition': 'attachment; filename="profile.json"',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      }
      if (action === 'preview' && bytes) {
        if (get('grantRevision') !== context.access?.grantRevision)
          return json({ code: 'conflict' }, 409)
        const plan = await previewTemplate(
          context,
          selected,
          get('expectedRevision'),
          'application/json',
          bytes
        )
        return respond(plan)
      }
      return json({
        ...view,
        actorId: context.actorId,
        accountId: context.accountId,
        grantRevision: context.access?.grantRevision,
        expiresAt: context.access?.expiresAt,
      })
    } catch {
      return json({ code: 'unavailable' }, 503)
    }
  }
}
