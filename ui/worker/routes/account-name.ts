// The organisation's name (25 Nov 2026: an organisation shows the
// business name, never a person's name).
//   PUT /api/accounts/:id/name        {name}  an Owner or Admin
//   PUT /api/staff/accounts/:id/name     {name}  staff Admin
// The name follows the same rule as a new account (routes/accounts.ts).
import { audit } from '../audit'
import { authorize, HttpError } from '../authz'
import { authorizeStaff } from '../staff'
import { accountName } from './accounts'
import { json, type Route } from './context'

const PATH = /^\/api\/(staff\/)?accounts\/(c[0-9a-hjkmnp-tv-z]{5})\/name$/

export const handleAccountName: Route = async (request, ctx) => {
  const m = PATH.exec(ctx.url.pathname)
  if (!m) return null
  if (request.method !== 'PUT')
    return json({ error: 'method not allowed' }, 405)
  if (!ctx.dir?.renameAccount) return json({ error: 'not connected' }, 404)
  const [, staff, account] = m
  if (staff)
    await authorizeStaff(
      ctx.dir,
      ctx.staffAccount,
      ctx.identity,
      'staff.accounts.rename'
    )
  else await authorize(ctx.dir, ctx.identity, account, 'account.rename')
  let value: unknown
  try {
    value = await request.json()
  } catch {
    value = null
  }
  const keys =
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.keys(value)
      : []
  const name =
    keys.includes('name') &&
    (keys.length === 1 ||
      (!staff && keys.length === 2 && keys.includes('expectedName')))
      ? accountName((value as { name: unknown }).name)
      : null
  // A name that ends like " (c7k2mq)" would look like a second account ID.
  if (!name || / \(c[0-9a-z]{5}\)$/i.test(name))
    throw new HttpError(
      400,
      'Give a name of 1 to 60 letters, digits, spaces or plain punctuation.'
    )
  if (!staff && keys.includes('expectedName')) {
    const live = (await ctx.dir.accountsOf(ctx.identity.uid)).find(
      (a) => a.id === account
    )
    if (!live) return json({ error: 'not found' }, 404)
    if (live.name !== (value as { expectedName: unknown }).expectedName)
      return json(
        { error: 'Organisation changed. Refresh before renaming.' },
        409
      )
  }
  await ctx.dir.renameAccount(account, name)
  await audit(
    ctx,
    account,
    staff ? 'staff.account.rename' : 'account.rename',
    name
  )
  return json({ id: account, name })
}
