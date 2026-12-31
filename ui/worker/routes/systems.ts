import { ACCOUNT_ID } from '../access'
import { allowed, authorize, blockedFrom, HttpError } from '../authz'
import { parseClaws } from '../claws'
import { json, type RouteContext } from './context'

// Managed boxes have no verified gateway generation. Never manufacture a
// Picker target, expose a host URL, or fall back from a restricted pilot.
export async function handleSystems(
  request: Request,
  ctx: RouteContext,
  pilot?: { enabled(account: string): boolean }
) {
  const match = /^\/api\/accounts\/([^/]+)\/systems$/.exec(ctx.url.pathname)
  if (!match) return null
  const accountId = match[1]
  const { dir, identity } = ctx
  if (
    !ACCOUNT_ID.test(accountId) ||
    !dir ||
    !identity.uid ||
    ctx.grantPolicy ||
    pilot?.enabled(accountId)
  )
    return json({ error: 'not found' }, 404)
  if (request.method !== 'GET')
    return json({ error: 'method not allowed' }, 405)
  const unavailable = () => json({ error: 'inventory unavailable' }, 503)
  try {
    const role = await authorize(dir, identity, accountId, 'boxes.read')
    const raw = await ctx.claws.get('claws')
    if (!raw) return unavailable()
    const records = parseClaws(raw, accountId)
    const mine = records.filter((r) => r.account === accountId)
    // Backup operations address a box globally by name. Ambiguous IDs
    // cannot safely identify the owning account.
    const ids = new Set<string>()
    const duplicates = new Set<string>()
    for (const { name } of records) {
      if (ids.has(name)) duplicates.add(name)
      ids.add(name)
    }
    const computers = []
    for (const { name: computerId, label } of mine) {
      if (
        !/^[bc][0-9a-hjkmnp-tv-z]{5}$/.test(computerId) ||
        duplicates.has(computerId)
      )
        return unavailable()
      if (
        role !== 'owner' &&
        (await blockedFrom(dir, accountId, computerId, identity.uid))
      )
        continue
      if (
        role === 'member' &&
        !(await dir.boxUsers(accountId, computerId)).some(
          (u) => u.uid === identity.uid
        )
      )
        continue
      computers.push({
        computerId,
        label: typeof label === 'string' && label.trim() ? label : computerId,
        backupClawId:
          ctx.data && allowed(role, 'boxes.backups.manage') ? computerId : null,
        capabilities: { resourceHistory: false, desktop: false },
        history: null,
        desktop: null,
      })
    }
    if ((await authorize(dir, identity, accountId, 'boxes.read')) !== role)
      return unavailable()
    return json({
      accountId,
      computers: computers.sort((a, b) => a.label.localeCompare(b.label)),
    })
  } catch (error) {
    if (error instanceof HttpError) throw error
    return unavailable()
  }
}
