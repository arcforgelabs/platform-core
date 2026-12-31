import type { CustomizeReader } from './connector'

// OpenClaw 5fecd066. The transport verifies the signed account, target,
// generation, bytes and revision before invoking either projection. These
// helpers never copy runtime errors, paths, env names or install commands.
type Report<K extends keyof CustomizeReader> = NonNullable<
  Awaited<ReturnType<NonNullable<CustomizeReader[K]>>>
>
type Plugin = Report<'plugins'>['data'][number]
type Skill = Report<'skills'>['data'][number]

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value)
  )
}

export function gatewayPlugins(reply: unknown): Plugin[] | undefined {
  if (
    !object(reply) ||
    !Array.isArray(reply.plugins) ||
    reply.plugins.length > 4096
  )
    return
  const result: Plugin[] = []
  const ids = new Set<string>()
  for (const p of reply.plugins) {
    if (!object(p) || typeof p.installed !== 'boolean') return
    // plugins.list includes catalog-only entries.
    if (!p.installed) continue
    if (
      !validId(p.id) ||
      ids.has(p.id) ||
      typeof p.enabled !== 'boolean' ||
      typeof p.origin !== 'string' ||
      !object(p.runtime)
    )
      return
    ids.add(p.id)
    const state = p.runtime.state
    const status =
      p.state === 'error' || state === 'service-failed'
        ? 'failed'
        : state === 'active'
          ? 'loaded'
          : state === 'disabled'
            ? 'disabled'
            : 'unknown'
    result.push({
      id: p.id,
      bundled: p.origin === 'bundled',
      enabled: p.enabled,
      status,
      restartRequired: null,
    })
  }
  return result
}

function missingCount(missing: unknown) {
  if (!object(missing)) return
  let count = 0
  for (const field of ['bins', 'anyBins', 'env', 'config', 'os']) {
    const items = missing[field]
    if (
      !Array.isArray(items) ||
      items.length > 256 ||
      items.some((v) => typeof v !== 'string')
    )
      return
    count += field === 'anyBins' ? Number(items.length > 0) : items.length
  }
  return count
}

export function agentSkills(
  upstreamAgentId: string,
  reply: unknown
): Skill[] | undefined {
  if (
    !upstreamAgentId ||
    !object(reply) ||
    reply.agentId !== upstreamAgentId ||
    !Array.isArray(reply.skills) ||
    reply.skills.length > 4096
  )
    return
  const result: Skill[] = []
  const ids = new Set<string>()
  for (const s of reply.skills) {
    if (
      !object(s) ||
      typeof s.blockedByAllowlist !== 'boolean' ||
      typeof s.blockedByAgentFilter !== 'boolean' ||
      typeof s.modelVisible !== 'boolean' ||
      typeof s.commandVisible !== 'boolean'
    )
      return
    if (
      s.blockedByAllowlist ||
      s.blockedByAgentFilter ||
      (!s.modelVisible && !s.commandVisible)
    )
      continue
    if (
      !validId(s.skillKey) ||
      ids.has(s.skillKey) ||
      typeof s.bundled !== 'boolean' ||
      typeof s.eligible !== 'boolean' ||
      typeof s.disabled !== 'boolean'
    )
      return
    const missingRequirements = missingCount(s.missing)
    if (missingRequirements === undefined) return
    ids.add(s.skillKey)
    result.push({
      id: s.skillKey,
      origin: s.bundled
        ? 'bundled'
        : s.source === 'openclaw-workspace'
          ? 'workspace'
          : s.source === 'openclaw-managed'
            ? 'shared'
            : 'other',
      eligible: s.eligible && !s.disabled && missingRequirements === 0,
      missingRequirements,
    })
  }
  return result
}
type Verified<K extends keyof CustomizeReader> = Omit<Report<K>, 'data'> & {
  reply: unknown
}
type Request<K extends keyof CustomizeReader> = Parameters<
  NonNullable<CustomizeReader[K]>
>[0]
type Transport = {
  listPlugins?: (
    request: Request<'plugins'>
  ) => Promise<Verified<'plugins'> | undefined>
  skillStatus?: (
    request: Request<'skills'>,
    params: { agentId: string }
  ) => Promise<Verified<'skills'> | undefined>
  profile?: CustomizeReader['profile']
}

export function connectorReader(transport: Transport): CustomizeReader {
  return {
    async plugins(request) {
      const report = await transport.listPlugins?.(request)
      if (!report) return
      const { reply, ...context } = report
      const data = gatewayPlugins(reply)
      return data ? { ...context, data } : undefined
    },
    async skills(request) {
      const agentId = request.target.upstreamAgentId
      const report = await transport.skillStatus?.(request, { agentId })
      if (!report) return
      const { reply, ...context } = report
      const data = agentSkills(agentId, reply)
      return data ? { ...context, data } : undefined
    },
    profile: transport.profile,
  }
}
