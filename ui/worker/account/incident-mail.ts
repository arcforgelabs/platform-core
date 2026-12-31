import { allowed } from '../authz'
import type { ConsoleDb } from '../db'
import { incidentEvents, type Audience } from '../signals/store'
import type { Target } from './contracts'
import { notifications } from './delivery'
import { noticeStore, readPreference } from './notice-store'
import { visible, type Scope } from './scope'

type Dependencies = Pick<
  Parameters<typeof notifications>[0],
  'directory' | 'destination' | 'send' | 'enabled'
> & {
  db: ConsoleDb
  account: string
  // Trusted Access and Inventory projection, refreshed on every attempt.
  scopes(recipient: string): Promise<readonly Scope[]>
}

function same(a: Target | null, b: Target | null) {
  return (
    !!a &&
    !!b &&
    a.computerId === b.computerId &&
    a.gatewayId === b.gatewayId &&
    a.generation === b.generation &&
    ((a.scope === 'gateway' && b.scope === 'gateway') ||
      (a.scope === 'agent' &&
        b.scope === 'agent' &&
        a.agentId === b.agentId &&
        a.upstreamAgentId === b.upstreamAgentId))
  )
}

// One system worker per account. Signals owns Inbox and dismissal state.
// Re-query the active occurrence, including parent outage suppression, at
// both enqueue and dispatch. Never send the event or its target to mail.
export function incidentMail(s: Dependencies) {
  const { db, account } = s
  async function events(uid: string, computerId: string) {
    const scopes = (await s.scopes(uid)).filter(
      (x) => x.inventory.computer.computerId === computerId
    )
    if (scopes.length !== 1) return null
    const scope = scopes[0]
    const { inventory, access } = scope
    const now = Date.now()
    if (
      !inventory.inventoryRevision ||
      !visible(
        scope,
        account,
        uid,
        { ...inventory.computer, scope: 'gateway' },
        now
      )
    )
      return null
    const audience: Audience = {
      ...inventory.computer,
      accountId: account,
      recipient: uid,
      grantRevision: access.grantRevision,
      expiresAt: access.expiresAt,
      agents: inventory.agents.filter((agent) =>
        visible(scope, account, uid, { ...agent, scope: 'agent' }, now)
      ),
    }
    const active = await incidentEvents(db, audience, now)
    return { scope, active }
  }
  const queue = notifications({
    ...s,
    store: noticeStore(db, account),
    preference: (d) => readPreference(db, d),
    async audience(d) {
      if (
        d.category !== 'incident' ||
        d.accountId !== account ||
        d.channel !== 'email' ||
        !d.target ||
        d.incidentId !== d.eventId
      )
        return null
      const fresh = await events(d.recipientId, d.target.computerId)
      return fresh?.active.some(
        (e) =>
          e.eventId === d.eventId &&
          e.incidentId === d.incidentId &&
          same(e.target, d.target)
      )
        ? { scope: fresh.scope }
        : null
    },
  })
  return {
    async publish(recipientId: string, computerId: string) {
      if (!s.enabled || !recipientId || !computerId) return 0
      const role = await s.directory.roleOf(account, recipientId)
      if (!role || !allowed(role, 'account.read')) return 0
      const p = await readPreference(db, {
        accountId: account,
        recipientId,
        category: 'incident',
        channel: 'email',
      })
      if (!p.enabled) return 0
      const snapshot = await events(recipientId, computerId)
      if (!snapshot) return 0
      let accepted = 0
      for (const event of snapshot.active) {
        if (await queue.enqueue({ ...p, ...event })) accepted++
      }
      return accepted
    },
    async drain() {
      if (!s.enabled) return 0
      const { results } = await db
        .prepare(ready)
        .bind(account)
        .all<{ delivery_key: string }>()
      for (const row of results) await queue.dispatch(row.delivery_key)
      return results.length
    },
  }
}

const ready =
  "SELECT delivery_key FROM notice_delivery WHERE account_id=? AND category='incident' AND state='queued' ORDER BY updated_at,delivery_key LIMIT 10"
