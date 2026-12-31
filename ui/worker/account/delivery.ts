import { allowed } from '../authz'
import type { AccountsDirectory } from '../keycloak'
import type { Delivery, Preference } from './contracts'
import { visible, type Scope } from './scope'

type State = 'queued' | 'sending' | 'sent' | 'suppressed' | 'dead' | 'uncertain'
type Entry = {
  delivery: Delivery
  state: State
  attempts: number
  claim?: string
}

// Access allocates the schema. The store must serialise mutations per key
// durably, including across workers. Never run external I/O inside update.
type Store = {
  update(
    key: string,
    change: (entry: Entry | null) => Entry | null
  ): Promise<Entry | null>
}

type Services = {
  enabled: boolean
  directory: Pick<AccountsDirectory, 'roleOf'>
  store: Store
  preference(d: Delivery): Promise<Preference | null>
  // Check the exact event's audience (including ticket ownership, public
  // visibility and incident scope) and current target mapping server-side.
  audience(d: Delivery): Promise<{ scope: Scope | null } | null>
  // Resolve only the current verified, enabled, non-bounced address.
  destination(
    account: string,
    uid: string
  ): Promise<{ email: string; verified: boolean; bounced: boolean } | null>
  send(
    notice:
      | { key: string; category: Preference['category']; email: string }
      | {
          key: string
          category: Preference['category']
          accountId: string
          recipientId: string
          incidentId: string | null
        }
  ): Promise<'sent' | 'rejected' | 'retry' | 'uncertain'>
}

function envelope(d: Delivery): Delivery {
  const t = d.target
  const target = t && {
    computerId: t.computerId,
    gatewayId: t.gatewayId,
    generation: t.generation,
    ...(t.scope === 'agent'
      ? {
          scope: t.scope,
          agentId: t.agentId,
          upstreamAgentId: t.upstreamAgentId,
        }
      : t.scope === 'node'
        ? { scope: t.scope, nodeId: t.nodeId }
        : { scope: t.scope }),
  }
  const {
    version,
    accountId,
    recipientId,
    channel,
    category,
    enabled,
    preferenceRevision,
    eventId,
    incidentId,
  } = d
  return {
    version,
    accountId,
    recipientId,
    channel,
    category,
    enabled,
    preferenceRevision,
    eventId,
    incidentId,
    target,
  }
}

async function keyFor(d: Delivery) {
  const key = JSON.stringify([d.accountId, d.eventId, d.recipientId, d.channel])
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(key)
  )
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')
}

function supported(d: Delivery) {
  if (
    d.version !== 1 ||
    !d.accountId ||
    !d.recipientId ||
    !d.eventId ||
    !d.preferenceRevision ||
    d.enabled !== true ||
    !['email', 'inbox'].includes(d.channel)
  )
    return false
  switch (d.category) {
    case 'billing':
      return d.target === null && d.incidentId === null
    case 'support.reply':
      return d.incidentId === null
    case 'agent.ready':
      return d.target?.scope === 'agent' && d.incidentId === null
    case 'backup.failed':
      return !!d.target && d.incidentId === null
    case 'incident':
      return !!d.incidentId && !!d.target
    default:
      return false // Mandatory security notices have their own lane.
  }
}

async function resolve(services: Services, d: Delivery) {
  if (!supported(d)) return null
  const role = await services.directory.roleOf(d.accountId, d.recipientId)
  if (
    !role ||
    !allowed(role, d.category === 'billing' ? 'billing.manage' : 'account.read')
  )
    return null
  const p = await services.preference(d)
  if (
    !p ||
    p.version !== 1 ||
    p.accountId !== d.accountId ||
    p.recipientId !== d.recipientId ||
    p.category !== d.category ||
    p.channel !== d.channel ||
    p.enabled !== true ||
    p.preferenceRevision !== d.preferenceRevision
  )
    return null
  const destination =
    d.channel === 'email'
      ? await services.destination(d.accountId, d.recipientId)
      : null
  if (
    d.channel === 'email' &&
    (destination?.verified !== true ||
      destination.bounced !== false ||
      !destination.email.trim())
  )
    return null
  const audience = await services.audience(d)
  if (
    !audience ||
    (d.target &&
      !visible(
        audience.scope,
        d.accountId,
        d.recipientId,
        d.target,
        Date.now()
      ))
  )
    return null
  return { email: destination?.email }
}

// Only trusted producers submit events. Never store an email address, body
// or provider response. Mail templates link through sign-in by category.
export function notifications(services: Services) {
  return {
    async enqueue(d: Delivery) {
      if (!services.enabled || !(await resolve(services, d))) return null
      const key = await keyFor(d)
      await services.store.update(
        key,
        (existing) =>
          existing ?? { delivery: envelope(d), state: 'queued', attempts: 0 }
      )
      return key
    },
    async dispatch(key: string) {
      if (!services.enabled) return
      const claim = crypto.randomUUID()
      const entry = await services.store.update(key, (existing) => {
        return existing?.state === 'queued'
          ? {
              ...existing,
              claim,
              state: 'sending',
              attempts: existing.attempts + 1,
            }
          : existing
      })
      if (entry?.claim !== claim || entry.state !== 'sending') return
      const d = entry.delivery
      let state: State = 'suppressed'
      let attempted = false
      try {
        const recipient =
          (await keyFor(d)) === key ? await resolve(services, d) : null
        if (recipient) {
          attempted = true
          const result = await services.send(
            recipient.email
              ? { key, category: d.category, email: recipient.email }
              : {
                  key,
                  category: d.category,
                  accountId: d.accountId,
                  recipientId: d.recipientId,
                  incidentId: d.incidentId,
                }
          )
          if (result === 'sent') state = 'sent'
          else if (result === 'rejected') state = 'dead'
          else if (result === 'retry')
            state = entry.attempts < 3 ? 'queued' : 'dead'
          else state = 'uncertain'
        }
      } catch {
        // An interrupted send or worker crash (sending) requires provider
        // reconciliation. Only a known pre-send failure can be retried.
        state = attempted ? 'uncertain' : entry.attempts < 3 ? 'queued' : 'dead'
      }
      await services.store.update(key, (current) =>
        current?.state === 'sending' && current.claim === claim
          ? { ...current, state }
          : current
      )
      return state
    },
  }
}
