import { accessShadow } from '../pg/access'
import type { Route } from '../routes/context'
import { inboxAudience } from './audience'
import { handleInbox } from './inbox-api'

type Services = {
  enabled: boolean
  db: Parameters<typeof handleInbox>[1]['db']
  load: Parameters<typeof accessShadow>[0]['load']
  inventory: (
    accountId: string,
    actorId: string
  ) => ReturnType<Parameters<typeof inboxAudience>[3]>
}

// Mount only in the authenticated route list after the shared JSON,
// origin and session checks. The private service owns the database binding.
export function notificationsRoute(services: Services): Route {
  return async (request, ctx) => {
    const path = new URL(request.url).pathname
    const match =
      /^\/api\/accounts\/(c[0-9a-hjkmnp-tv-z]{5})\/notifications(?:\/|$)/.exec(
        path
      )
    if (!match) return null
    if (
      services.enabled !== true ||
      !ctx.dir ||
      !ctx.identity.uid ||
      path !== ctx.url.pathname
    )
      return Response.json(
        { code: 'not_found' },
        { status: 404, headers: { 'cache-control': 'no-store' } }
      )
    const accountId = match[1]
    const access = accessShadow({
      enabled: true,
      directory: ctx.dir,
      load: services.load,
    })
    const authorize = inboxAudience(access, ctx.identity, accountId, () =>
      services.inventory(accountId, ctx.identity.uid)
    )
    return handleInbox(request, { enabled: true, db: services.db, authorize })
  }
}
