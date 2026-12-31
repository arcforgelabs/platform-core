import { ACCOUNT_ID } from '../access'
import { authorize, allowed } from '../authz'
import { json, type Route } from '../routes/context'
import type { Preference } from './contracts'
import { readPreference, savePreference } from './notice-store'

const categories: Preference['category'][] = [
  'agent.ready',
  'backup.failed',
  'billing',
  'support.reply',
  'incident',
]
const channels: Preference['channel'][] = ['email', 'inbox']

export function preferences(enabled: boolean): Route {
  return async (request, ctx) => {
    const match = /^\/api\/accounts\/([^/]+)\/preferences$/.exec(
      ctx.url.pathname
    )
    if (!match) return null
    const accountId = match[1]
    if (!enabled || !ctx.dir || !ctx.data || !ACCOUNT_ID.test(accountId))
      return json({ error: 'not found' }, 404)
    const role = await authorize(
      ctx.dir,
      ctx.identity,
      accountId,
      'account.read'
    )
    const recipientId = ctx.identity.uid
    const db = await ctx.data.forAccount(accountId)
    const supported = categories.filter(
      (c) => c !== 'billing' || allowed(role, 'billing.manage')
    )
    if (request.method === 'GET') {
      const entries = await Promise.all(
        supported.flatMap((category) =>
          channels.map((channel) =>
            readPreference(db, { accountId, recipientId, category, channel })
          )
        )
      )
      return json({ preferences: entries })
    }
    if (request.method !== 'PUT')
      return json({ error: 'method not allowed' }, 405)
    const input = await request.json<Partial<Preference>>().catch(() => null)
    if (
      !input ||
      Object.keys(input).some(
        (k) =>
          !['category', 'channel', 'enabled', 'preferenceRevision'].includes(k)
      ) ||
      !input.category ||
      !supported.includes(input.category) ||
      !input.channel ||
      !channels.includes(input.channel) ||
      typeof input.enabled !== 'boolean' ||
      typeof input.preferenceRevision !== 'string' ||
      !input.preferenceRevision ||
      input.preferenceRevision.length > 64
    )
      return json({ error: 'invalid' }, 400)
    const saved = await savePreference(db, {
      version: 1,
      accountId,
      recipientId,
      category: input.category,
      channel: input.channel,
      enabled: input.enabled,
      preferenceRevision: input.preferenceRevision,
    })
    return saved
      ? json({ preference: saved })
      : json({ error: 'conflict' }, 409)
  }
}
