import { HttpError } from '../authz'
import type { ConsoleDb } from '../db'
import { inbox, receipt, type Audience } from './store'

type Context = {
  enabled: boolean
  db: ConsoleDb
  // Resolve from session and current directory on every request, after
  // the shared router's authentication and same-origin write checks.
  authorize: () => Promise<{
    accountId: string
    recipient: string
    grants: Audience[]
  } | null>
}
export async function handleInbox(request: Request, ctx: Context) {
  const reply = (body: unknown, status = 200) =>
    Response.json(body, {
      status,
      headers: { 'cache-control': 'private, no-store' },
    })
  const hidden = () => reply({ code: 'not_found' }, 404)
  if (!ctx.enabled) return hidden()
  const path = new URL(request.url).pathname.match(
    /^\/api\/accounts\/([a-z0-9]{6})\/notifications(?:\/([a-f0-9-]{36})\/receipt)?$/
  )
  if (!path) return hidden()
  const [, account, occurrence] = path
  const write = !!occurrence
  if (request.method !== (write ? 'PUT' : 'GET')) return hidden()
  const action = write
    ? await request
        .json<{ action?: unknown }>()
        .then((b) => b?.action)
        .catch(() => null)
    : null
  if (write && action !== 'read' && action !== 'dismiss')
    return reply({ code: 'invalid' }, 400)
  try {
    const user = await ctx.authorize()
    if (!user || user.accountId !== account) return hidden()
    const now = Date.now()
    const items = []
    for (const grant of user.grants) {
      if (
        grant.accountId !== account ||
        grant.recipient !== user.recipient ||
        grant.expiresAt <= now
      )
        continue
      if (action === 'read' || action === 'dismiss') {
        if (await receipt(ctx.db, grant, occurrence, action, Date.now()))
          return reply({ ok: true })
      } else items.push(...(await inbox(ctx.db, grant, now)))
    }
    if (write) return hidden()
    if (user.grants.some((g) => g.expiresAt <= Date.now()))
      return reply({ code: 'expired' }, 409)
    const current = await ctx.authorize()
    if (
      !current ||
      current.accountId !== account ||
      current.recipient !== user.recipient ||
      user.grants.some(
        (g) =>
          !current.grants.some(
            (f) =>
              f.accountId === account &&
              f.recipient === user.recipient &&
              f.computerId === g.computerId &&
              f.gatewayId === g.gatewayId &&
              f.generation === g.generation &&
              f.grantRevision === g.grantRevision &&
              f.expiresAt > Date.now() &&
              g.agents.every((a) =>
                f.agents.some(
                  (b) =>
                    a.agentId === b.agentId &&
                    a.upstreamAgentId === b.upstreamAgentId
                )
              )
          )
      )
    )
      return hidden()
    items.sort(
      (a, b) => b.at - a.at || a.occurrence.localeCompare(b.occurrence)
    )
    return reply({ items, count: items.length })
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return hidden()
    return reply({ code: 'unavailable' }, 503)
  }
}
