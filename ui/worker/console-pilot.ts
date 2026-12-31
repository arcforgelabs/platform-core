import { ACCOUNT_ID } from './access'
import { preferences } from './account/preferences'
import { sessionActivity } from './account/session-activity'
import { customizeRoute } from './customize/route'
import { gatewayConsole } from './gateways/console'
import { memberGrants } from './pg/member-grants'
import { json, type RouteContext } from './routes/context'
import { notificationsRoute } from './signals/route'

type GatewayServices = Parameters<typeof gatewayConsole>[0]
type Target = Parameters<ReturnType<typeof gatewayConsole>['resolve']>[2]

// Installed only by the trusted Worker composition root. A shadow comparison
// cannot supply these decisions. No request or environment JSON is a service.
export type ConsolePilot = {
  enabled(accountId: string): boolean
  gateways: Omit<GatewayServices, 'enabled'>
  customize?: Parameters<typeof customizeRoute>[0]
  grantPolicy?: RouteContext['grantPolicy']
  signals?: Omit<Parameters<typeof notificationsRoute>[0], 'load'>
  preferences?: boolean
  sessions?: Parameters<typeof sessionActivity>[0] & {
    // Independently authorized session visibility, never inferred from agent.open.
    choices(
      identity: RouteContext['identity'],
      accountId: string
    ): Promise<{ id: string; name: string }[] | null>
  }
}

export function pilotAccount(
  pilot: ConsolePilot | undefined,
  accounts: { id: string }[]
) {
  return accounts.length === 1 &&
    ACCOUNT_ID.test(accounts[0].id) &&
    pilot?.enabled(accounts[0].id)
    ? accounts[0].id
    : undefined
}

export async function consoleRoute(
  request: Request,
  ctx: RouteContext,
  pilot?: ConsolePilot
) {
  const path =
    /^\/api\/accounts\/([^/]+)\/(notifications(?:\/[^/]+\/receipt)?|preferences|agents|agents\/resolve|customize(?:\/[^/]+)?|session-activity)$/.exec(
      ctx.url.pathname
    )
  if (!path || !pilot) return null
  const [, accountId, action] = path
  const hidden = () => json({ code: 'not_found' }, 404)
  const { dir, identity } = ctx
  const actorId = identity.uid
  if (
    !dir ||
    !actorId ||
    !ACCOUNT_ID.test(accountId) ||
    !pilot.enabled(accountId)
  )
    return hidden()
  if (pilotAccount(pilot, await dir.accountsOf(actorId)) !== accountId)
    return hidden()
  if (action.startsWith('notifications'))
    return pilot.signals && ctx.data && ctx.grantPolicy
      ? notificationsRoute({
          ...pilot.signals,
          load: memberGrants(ctx.data, dir, ctx.grantPolicy).load,
        })(request, ctx)
      : hidden()
  if (action === 'preferences')
    return preferences(pilot.preferences === true)(request, ctx)
  if (action.startsWith('customize'))
    return pilot.customize
      ? customizeRoute(pilot.customize)(request, ctx)
      : hidden()
  if (action === 'session-activity')
    return pilot.sessions
      ? sessionActivity(pilot.sessions)(request, ctx)
      : hidden()
  const opening = action === 'agents/resolve'
  if (request.method !== (opening ? 'POST' : 'GET')) return hidden()
  const body = opening
    ? await request
        .json<{ target: Target; grantRevision: string; actorId: string }>()
        .catch(() => null)
    : null
  if (opening && (!body?.target || body.actorId !== actorId)) return hidden()

  // A single assignment revision covers the actor's computers. Read it again
  // after discovery. Never expose the gateway adapter's aggregated revision
  // as an individual grant revision to Customize or Signals.
  const { access, load } = pilot.gateways
  let grantRevision: string | undefined
  let expiresAt = Number.MAX_SAFE_INTEGER
  const api = gatewayConsole({
    enabled: true,
    load,
    access: {
      async visible(user, id) {
        const grants = await access.visible(user, id)
        if (!grants.length) return []
        grantRevision ??= grants[0].grantRevision
        if (
          !grantRevision ||
          grants.some(
            (g) =>
              g.accountId !== accountId ||
              g.actorId !== actorId ||
              g.grantRevision !== grantRevision ||
              !Number.isSafeInteger(g.expiresAt)
          )
        )
          return []
        for (const grant of grants)
          expiresAt = Math.min(expiresAt, grant.expiresAt)
        if (
          expiresAt <= Date.now() ||
          (body && body.grantRevision !== grantRevision)
        )
          return []
        return grants
      },
    },
  })
  if (body) {
    const result = await api.resolve(identity, accountId, body.target)
    if (!('href' in result) || expiresAt <= Date.now()) return hidden()
    return json({ href: result.href })
  }
  const inspect =
    ctx.url.searchParams.get('view') === 'customize' &&
    pilot.customize?.enabled(accountId) === true
  const { agents, machines } = await api.list(identity, accountId, '', inspect)
  if (!grantRevision || expiresAt <= Date.now()) return hidden()
  return json({
    accountId,
    actorId,
    grantRevision,
    expiresAt,
    agents,
    // No desktop control until the bridge can close revoked sessions.
    machines: inspect ? [] : machines.map((row) => ({ ...row, desktop: null })),
    targets:
      ctx.grantPolicy && ctx.data && pilot.signals?.enabled
        ? machines.flatMap(({ target, agents }) => {
            if (target.nodeId !== null) return []
            const { computerId, gatewayId, generation } = target
            const host = { accountId, computerId, gatewayId, generation }
            return [
              { ...host, label: computerId, agentId: null },
              ...agents.map((a) => ({
                ...host,
                agentId: a.agentId,
                label: a.agentId,
              })),
            ]
          })
        : undefined,
    customize: !!pilot.customize?.enabled(accountId),
  })
}
