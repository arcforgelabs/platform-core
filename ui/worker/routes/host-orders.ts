import { localKey, type LocalPlacement } from '../../gateway-placement'
import { authorize } from '../authz'
import { json, type Route } from './context'

// Private service binding. A release must supply the enrolled Host directory,
// the order ledger and admission at dispatch. No endpoint is supplied by a PC.
type Principal = { accountId: string; actorId: string }
type Quote = {
  orderId: string
  quoteRevision: string
  amountMinor: number
  recurringMinor: number
  currency: string
  validUntil: number
  usageTerms: string
}
export interface HostOrders {
  confirmComputer?(
    user: Principal,
    requestId: string,
    code: string
  ): Promise<void>
  load(user: Principal): Promise<{
    signIns?: Array<{ id: string; label: string; expiresAt: number }>
    grantRevision: string
    computers: Array<Omit<LocalPlacement, 'kind'> & { label: string }>
    source: { kind: 'template'; id: string; revision: string }
    pending: { quote: Quote; placement: LocalPlacement; name: string } | null
  }>
  quote(
    user: Principal,
    input: {
      requestId: string
      placement: LocalPlacement
      name: string
      grantRevision: string
      source: { kind: 'template'; id: string; revision: string }
    }
  ): Promise<Quote>
  accept(
    user: Principal,
    orderId: string,
    revision: string
  ): Promise<'accepted' | 'expired-unaccepted'>
  acknowledge(user: Principal, orderId: string, revision: string): Promise<void>
  status(
    user: Principal,
    orderId: string,
    revision: string
  ): Promise<'accepted' | 'unaccepted' | 'expired-unaccepted' | 'unknown'>
}

export const handleHostOrders: Route = async (request, ctx) => {
  const match = /^\/api\/accounts\/(c[0-9a-hjkmnp-tv-z]{5})\/host-orders$/.exec(
    ctx.url.pathname
  )
  if (!match) return null
  const { dir, identity, hostOrders } = ctx
  if (!dir || !identity.uid) return json({ error: 'not found' }, 404)
  const accountId = match[1]
  await authorize(dir, identity, accountId, 'local-gateways.manage')
  if (!hostOrders)
    return request.method === 'GET'
      ? json({ enabled: false })
      : json({ error: 'not found' }, 404)
  const user = { actorId: identity.uid, accountId }
  if (request.method === 'GET') {
    const { grantRevision, source, computers, pending, signIns } =
      await hostOrders.load(user)
    return json({
      enabled: true,
      actorId: user.actorId,
      grantRevision,
      source,
      computers,
      pending,
      signIns,
    })
  }
  if (request.method !== 'POST')
    return json({ error: 'method not allowed' }, 405)
  const input = await request.json<Record<string, unknown>>().catch(() => null)
  const invalid = () => json({ error: 'Invalid Host order.' }, 400)
  if (!input) return invalid()
  const { action, orderId, revision } = input
  if (action === 'confirm-computer') {
    if (
      !hostOrders.confirmComputer ||
      typeof input.code !== 'string' ||
      !/^[a-f0-9]{8}$/.test(input.code) ||
      typeof input.id !== 'string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(input.id)
    )
      return invalid()
    await hostOrders.confirmComputer(user, input.id, input.code)
    return json({ ok: true })
  }
  if (action === 'status' || action === 'accept' || action === 'acknowledge') {
    if (
      typeof orderId !== 'string' ||
      !orderId ||
      typeof revision !== 'string' ||
      !revision
    )
      return invalid()
    if (action === 'acknowledge') {
      await hostOrders.acknowledge(user, orderId, revision)
      return json({ ok: true })
    }
    return json(await hostOrders[action](user, orderId, revision))
  }
  const { name, requestId, placement, grantRevision, source } = input
  if (
    action !== 'quote' ||
    typeof name !== 'string' ||
    name.length > 40 ||
    typeof requestId !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(requestId) ||
    !placement ||
    typeof placement !== 'object' ||
    !('kind' in placement) ||
    'draft' in placement ||
    placement.kind !== 'local'
  )
    return invalid()
  let key: string
  try {
    key = JSON.stringify(localKey(placement as LocalPlacement))
  } catch {
    return invalid()
  }
  const current = await hostOrders.load(user)
  const computer = current.computers.find(
    (c) => JSON.stringify(localKey({ ...c, kind: 'local' })) === key
  )
  if (
    !computer ||
    current.pending ||
    current.grantRevision !== grantRevision ||
    !source ||
    typeof source !== 'object' ||
    !('id' in source) ||
    !('revision' in source) ||
    source.id !== current.source.id ||
    source.revision !== current.source.revision
  )
    return json({ error: 'Check this computer and reload the order.' }, 409)
  const { computerId, generation, offerId } = computer
  return json(
    await hostOrders.quote(user, {
      requestId,
      placement: { kind: 'local', computerId, generation, offerId },
      name: name.trim(),
      source: current.source,
      grantRevision,
    })
  )
}
