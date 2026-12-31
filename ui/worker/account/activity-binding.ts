import { ACCOUNT_ID } from '../access'
import { json, type RouteContext } from '../routes/context'
import type { Agent } from './contracts'
import { visible, type Scope } from './scope'
import { sessionActivity, type Observation } from './session-activity'

// Private RPC only. The projection owner must explicitly authorize session
// history for each target and member, separately from general agent access.
type Permission = {
  accountId: string
  viewer: string
  revision: string
  members: string[]
  agents: { target: Agent & { scope: 'agent' }; name: string; scope: Scope }[]
}
export type ActivityBinding = {
  permission(account: string, viewer: string): Promise<Permission | null>
  observations(
    account: string,
    viewer: string,
    revision: string,
    from: number,
    until: number
  ): Promise<{
    accountId: string
    viewer: string
    revision: string
    sessions: Observation[]
    observedAt: number
  } | null>
}

async function permission(
  service: ActivityBinding,
  account: string,
  viewer: string
) {
  const p = await service.permission(account, viewer)
  if (!p || p.accountId !== account || p.viewer !== viewer || !p.revision)
    return null
  const agents = new Map<string, Permission['agents'][number]>()
  for (const entry of p.agents) {
    const { target, scope } = entry
    if (
      target.scope !== 'agent' ||
      !visible(scope, account, viewer, target, Date.now()) ||
      agents.has(target.agentId)
    )
      return null
    agents.set(target.agentId, entry)
  }
  return { agents, members: new Set(p.members), revision: p.revision }
}

export async function activityFeatures(
  service: ActivityBinding | undefined,
  ctx: RouteContext,
  accounts: { id: string }[]
) {
  const viewer = ctx.identity.uid
  if (!service || !viewer || !ctx.dir) return
  const entries = await Promise.all(
    accounts
      .filter(({ id }) => ACCOUNT_ID.test(id) && id !== ctx.staffAccount)
      .map(async ({ id }) => {
        try {
          const p = await permission(service, id, viewer)
          if (p)
            return [
              id,
              {
                activity: {
                  agents: Array.from(p.agents.values(), ({ target, name }) => ({
                    id: target.agentId,
                    name,
                  })),
                },
              },
            ] as const
        } catch {
          // Keep sign-in available if the projection is unavailable.
        }
      })
  )
  const enabled = entries.filter((e) => e !== undefined)
  return enabled.length ? Object.fromEntries(enabled) : undefined
}

export async function boundActivity(
  request: Request,
  ctx: RouteContext,
  service: ActivityBinding
) {
  const source = sessionActivity({
    enabled: true,
    async read(account, viewer, from, until) {
      if (!viewer || account === ctx.staffAccount || request.signal.aborted)
        return null
      const before = await permission(service, account, viewer)
      if (!before) return null
      const snapshot = await service.observations(
        account,
        viewer,
        before.revision,
        from,
        until
      )
      if (
        !snapshot ||
        snapshot.accountId !== account ||
        snapshot.viewer !== viewer ||
        snapshot.revision !== before.revision
      )
        return null
      const after = await permission(service, account, viewer)
      if (
        !after ||
        after.revision !== before.revision ||
        request.signal.aborted
      )
        return null
      return {
        sessions: snapshot.sessions,
        observedAt: snapshot.observedAt,
        canSeeMember: (uid) =>
          before.members.has(uid) && after.members.has(uid),
        scopeFor(target) {
          const entry = after.agents.get(target.agentId)
          const prior = before.agents.get(target.agentId)
          if (
            !entry ||
            !prior ||
            prior.scope.access.grantRevision !==
              entry.scope.access.grantRevision ||
            !visible(prior.scope, account, viewer, target, Date.now())
          )
            return null
          return entry.scope
        },
      }
    },
  })
  try {
    const result = await source(request, ctx)
    if (!result?.ok) return result
    const id = ctx.url.pathname.split('/')[3]
    return (await ctx.dir?.roleOf(id, ctx.identity.uid)) &&
      !request.signal.aborted
      ? result
      : json({ error: 'forbidden' }, 403)
  } catch {
    return json({ error: 'unavailable' }, 503)
  }
}
