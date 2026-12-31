import type { ConsoleDb } from '../db'
import type { Delivery } from './contracts'
import { notifications } from './delivery'
import { noticeStore, readPreference } from './notice-store'

type Services = Parameters<typeof notifications>[0]
type Event = Pick<
  Delivery,
  'accountId' | 'recipientId' | 'eventId' | 'target' | 'version'
> & {
  category: 'agent.ready' | 'backup.failed' | 'billing'
}

// Only called by verified server producers. The supplied audience resolver
// must match the event and current target, including after a retry. Signals
// and Support use their own producers and dispatch filters.
export function noticeJobs(
  db: ConsoleDb,
  account: string,
  services: Omit<Services, 'store' | 'preference'>
) {
  const queue = notifications({
    ...services,
    store: noticeStore(db, account),
    preference: (d) => readPreference(db, d),
  })
  return {
    async publish(event: Event) {
      if (
        !services.enabled ||
        event.version !== 1 ||
        event.accountId !== account ||
        !event.recipientId ||
        !event.eventId ||
        !['agent.ready', 'backup.failed', 'billing'].includes(event.category)
      )
        return
      for (const channel of ['email', 'inbox'] as const) {
        const p = await readPreference(db, {
          accountId: account,
          recipientId: event.recipientId,
          category: event.category,
          channel,
        })
        if (p.enabled)
          await queue.enqueue({
            ...p,
            eventId: event.eventId,
            target: event.target,
            incidentId: null,
          })
      }
    },
    async drain() {
      if (!services.enabled) return 0
      const { results } = await db
        .prepare(ready)
        .bind(account)
        .all<{ delivery_key: string }>()
      for (const row of results) await queue.dispatch(row.delivery_key)
      return results.length
    },
  }
}

// Internal system-connection review. An unresolved provider receipt must
// never be interpreted as permission to send again.
export async function reviewNotices(db: ConsoleDb, account: string) {
  const { results } = await db.prepare(review).bind(account).all<{
    delivery_key: string
    category: string
    state: 'dead' | 'uncertain' | 'sending'
    updated_at: number
  }>()
  return results.map((r) => ({
    key: r.delivery_key,
    category: r.category,
    state: r.state,
    updatedAt: r.updated_at,
  }))
}

const ready =
  "SELECT delivery_key FROM notice_delivery WHERE account_id=? AND category IN ('agent.ready','backup.failed','billing') AND state='queued' ORDER BY updated_at,delivery_key LIMIT 10"
const review =
  "SELECT delivery_key,category,state,updated_at FROM notice_delivery WHERE account_id=? AND state IN ('dead','uncertain','sending') ORDER BY updated_at,delivery_key LIMIT 100"
