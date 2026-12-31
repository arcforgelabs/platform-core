import { ACCOUNT_ID } from '../access'
import { consoleRoute } from '../console-pilot'
import { json, type RouteContext } from '../routes/context'
import { connectorBindings } from './connector-bindings'
import { connectorTransport } from './connector-transport'

// Only the release's trusted composition root can supply these services.
// Access decisions, registry claims and enrollment must be independent of RPCs.
export type InventoryServices = Pick<
  Parameters<typeof connectorBindings>[3],
  'enabled' | 'customizeEnabled' | 'access' | 'registry'
> &
  Pick<Parameters<typeof connectorTransport>[0], 'keys' | 'channel'>

function enabledFor(
  services: InventoryServices | undefined,
  ctx: RouteContext,
  id: string
) {
  return (
    !!ctx.identity.uid &&
    id !== ctx.staffAccount &&
    ACCOUNT_ID.test(id) &&
    services?.enabled(id) === true &&
    services.customizeEnabled?.(id) === true
  )
}

export function inventoryAccount(
  services: InventoryServices | undefined,
  ctx: RouteContext,
  accounts: { id: string }[]
) {
  return accounts.length === 1 && enabledFor(services, ctx, accounts[0].id)
    ? accounts[0].id
    : undefined
}

export async function inventoryRoute(
  request: Request,
  ctx: RouteContext,
  services: InventoryServices
) {
  const { identity, url, dir } = ctx
  const accountId = inventoryTarget(request, url)
  if (!accountId) return null
  const hidden = () => json({ code: 'not_found' }, 404)
  const { signal } = request
  const enabled = (id: string) =>
    !signal.aborted && id === accountId && enabledFor(services, ctx, id)
  if (!dir || !enabled(accountId)) return hidden()
  // The account router verifies live single-account membership before discovery.
  // Recheck it after the calls as well, before releasing the response.
  const transport = connectorTransport({
    enabled: () => enabled(accountId),
    keys: services.keys.bind(services),
    channel: services.channel.bind(services),
  })
  const bindings = connectorBindings(identity, accountId, signal, {
    enabled,
    customizeEnabled: enabled,
    access: services.access,
    registry: services.registry.bind(services),
    verifiedRoutes: async () => [],
    keys: transport.keys,
    read(grant, query, abort) {
      if (
        query.kind !== 'agents.list' &&
        query.kind !== 'plugins.list' &&
        query.kind !== 'skills.status'
      )
        return Promise.resolve(null)
      return transport.read(grant, query, abort)
    },
  })
  const result = await consoleRoute(request, ctx, { enabled, ...bindings })
  if (!result?.ok) return result
  return inventoryAccount(services, ctx, await dir.accountsOf(identity.uid)) ===
    accountId && !signal.aborted
    ? result
    : hidden()
}

function inventoryTarget(request: Request, url: URL) {
  const match =
    /^\/api\/accounts\/(c[0-9a-hjkmnp-tv-z]{5})\/(agents|customize)$/.exec(
      url.pathname
    )
  if (!match || request.method !== 'GET') return null
  const [, accountId, action] = match
  const views = url.searchParams.getAll('view')
  if (action === 'agents' && (views.length !== 1 || views[0] !== 'customize'))
    return null
  return accountId
}

// Private service binding only. The connector owner supplies the directory,
// registry and channels. No browser cookies, headers or raw RPCs cross here.
export function inventoryService(
  services: InventoryServices,
  context: Pick<RouteContext, 'dir' | 'staffAccount' | 'claws'>
) {
  return {
    async admitted(id: string) {
      return (
        ACCOUNT_ID.test(id) &&
        id !== context.staffAccount &&
        services.enabled(id) === true &&
        services.customizeEnabled?.(id) === true
      )
    },
    async inspect(identity: RouteContext['identity'], path: string) {
      const url = new URL('https://inventory.internal' + path)
      if (url.origin !== 'https://inventory.internal') return null
      const request = new Request(url, { signal: AbortSignal.timeout(15000) })
      const response = await inventoryRoute(
        request,
        { ...context, identity, url },
        services
      )
      return response?.ok ? await response.json() : null
    },
  }
}
export type InventoryBinding = ReturnType<typeof inventoryService>

export async function boundAccount(
  binding: InventoryBinding | undefined,
  ctx: RouteContext,
  accounts: { id: string }[]
) {
  const id = accounts.length === 1 ? accounts[0].id : undefined
  if (
    !binding ||
    !ctx.identity.uid ||
    !id ||
    !ACCOUNT_ID.test(id) ||
    id === ctx.staffAccount
  )
    return
  try {
    if ((await binding.admitted(id)) === true) return id
  } catch {
    // A failed connector must not prevent sign-in.
  }
}

export async function boundInventory(
  request: Request,
  ctx: RouteContext,
  binding: InventoryBinding
) {
  const id = inventoryTarget(request, ctx.url)
  if (!id) return null
  const allowed = async () =>
    !!ctx.dir &&
    !request.signal.aborted &&
    (await boundAccount(
      binding,
      ctx,
      await ctx.dir.accountsOf(ctx.identity.uid)
    )) === id
  try {
    if (await allowed()) {
      const view = await binding.inspect(
        ctx.identity,
        ctx.url.pathname + ctx.url.search
      )
      if (view && (await allowed()) && !request.signal.aborted)
        return json(view)
    }
  } catch {
    // Deny unavailable reads without disclosing private service errors.
  }
  return json({ code: 'not_found' }, 404)
}
