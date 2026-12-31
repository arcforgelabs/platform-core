import { readCustomize, type CustomizeContext } from './inventory'

type Target = Parameters<typeof readCustomize>[1]
type Host = Omit<Target, 'scope' | 'agentId' | 'upstreamAgentId'> & {
  scope: 'gateway'
}
type Reports = CustomizeContext['reports']
type Request<T> = { version: 1; accountId: string; target: T }

// Only the transport owner constructs this after signature verification,
// capability negotiation and normalization. Missing methods remain absent.
export type CustomizeReader = {
  plugins?: (request: Request<Host>) => Promise<Reports['plugins']>
  skills?: (request: Request<Target>) => Promise<Reports['skills']>
  profile?: (request: Request<Target>) => Promise<Reports['profile']>
}

type Scope = Omit<CustomizeContext, 'reports'>

export async function loadCustomizeContext(
  resolve: () => Promise<Scope>,
  selected: Target,
  reader: CustomizeReader
) {
  const initial = await resolve()
  const view = readCustomize({ ...initial, reports: {} }, selected)
  if (!view.ok) return view
  const { computerId, gatewayId, generation } = view.target
  const request = {
    version: 1 as const,
    accountId: initial.accountId,
    target: view.target,
  }
  const [plugins, skills, profile] = await Promise.allSettled([
    Promise.resolve().then(() =>
      reader.plugins?.({
        ...request,
        target: { computerId, gatewayId, generation, scope: 'gateway' },
      })
    ),
    Promise.resolve().then(() => reader.skills?.(request)),
    Promise.resolve().then(() => reader.profile?.(request)),
  ])
  const current = await resolve()
  if (
    current.actorId !== initial.actorId ||
    current.accountId !== initial.accountId ||
    current.access?.grantRevision !== initial.access?.grantRevision
  )
    return { ok: false, code: 'not_found' } as const
  const context: CustomizeContext = {
    ...current,
    reports: {
      plugins: plugins.status === 'fulfilled' ? plugins.value : undefined,
      skills: skills.status === 'fulfilled' ? skills.value : undefined,
      profile: profile.status === 'fulfilled' ? profile.value : undefined,
    },
  }
  const checked = readCustomize(context, view.target)
  return checked.ok ? ({ ok: true, context, view: checked } as const) : checked
}
export async function loadCustomize(
  ...args: Parameters<typeof loadCustomizeContext>
) {
  const loaded = await loadCustomizeContext(...args)
  return loaded.ok ? loaded.view : loaded
}
