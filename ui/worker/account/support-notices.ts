import { allowed, blockedFrom } from '../authz'
import type { ConsoleDb } from '../db'
import type { AccountsDirectory } from '../keycloak'
import { invitation } from '../reef-chat'
import type { Delivery } from './contracts'
import { notifications } from './delivery'
import { noticeStore, readPreference } from './notice-store'

// Consume only canonical public replies. Private notes and delivery echoes
// never enter this projection. A re-import keeps the provider event ID.
type Row = {
  id: number
  ticket_id: string
  opened_by: string
  box_id: string | null
  body: string
  chatwoot_message_id: number | null
}

function event(row: Row) {
  return (
    'support.reply:' +
    row.ticket_id +
    ':' +
    (row.chatwoot_message_id === null
      ? 'local:' + row.id
      : 'desk:' + row.chatwoot_message_id)
  )
}

type Services = Pick<
  Parameters<typeof notifications>[0],
  'send' | 'destination' | 'enabled'
> & {
  directory: AccountsDirectory
  db: ConsoleDb
  account: string
  // Release cutoff. Never backfill old conversations on activation.
  since: number
}

const pending = `SELECT m.id,m.ticket_id,m.body,m.chatwoot_message_id,t.opened_by,t.box_id
 FROM support_messages m JOIN support_tickets t ON t.id=m.ticket_id
 WHERE t.account_id=? AND t.source='console' AND m.author_kind='staff'
 AND m.at>=? AND m.notice_published_at IS NULL ORDER BY m.id LIMIT 10`
const current = `SELECT m.id,m.ticket_id,m.body,m.chatwoot_message_id,t.opened_by,t.box_id
 FROM support_messages m JOIN support_tickets t ON t.id=m.ticket_id
 WHERE t.account_id=? AND t.source='console' AND m.author_kind='staff'
 AND m.at>=? AND m.ticket_id=? AND (m.chatwoot_message_id=? OR (m.chatwoot_message_id IS NULL AND m.id=?))`
const ready =
  "SELECT delivery_key FROM notice_delivery WHERE account_id=? AND category='support.reply' AND state='queued' ORDER BY updated_at,delivery_key LIMIT 10"
const complete =
  'UPDATE support_messages SET notice_published_at=? WHERE id=? AND ticket_id=? AND notice_published_at IS NULL'

// Use the system connection only. Derive the requester here, then re-read
// the reply and box policy at dispatch. This lane cannot grant support access.
export function supportNotices(s: Services) {
  const { db, account, directory, since } = s
  const enabled = s.enabled && Number.isSafeInteger(since) && since > 0
  async function audience(d: Delivery) {
    if (
      d.category !== 'support.reply' ||
      d.accountId !== account ||
      d.target !== null
    )
      return null
    const match =
      /^support\.reply:(s[a-z0-9]{9}):(desk|local):([1-9]\d*)$/.exec(d.eventId)
    if (!match) return null
    const id = Number(match[3])
    if (!Number.isSafeInteger(id)) return null
    const desk = match[2] === 'desk'
    const row = await db
      .prepare(current)
      .bind(account, since, match[1], desk ? id : null, desk ? null : id)
      .first<Row>()
    if (
      !row ||
      event(row) !== d.eventId ||
      row.opened_by !== d.recipientId ||
      invitation.test(row.body)
    )
      return null
    const role = await directory.roleOf(account, row.opened_by)
    if (
      !role ||
      !allowed(role, 'support.tickets') ||
      (role !== 'owner' &&
        row.box_id &&
        (await blockedFrom(directory, account, row.box_id, row.opened_by)))
    )
      return null
    return { scope: null }
  }
  const q = notifications({
    ...s,
    enabled,
    store: noticeStore(db, account),
    preference: (d) => readPreference(db, d),
    audience,
  })
  return {
    async publish() {
      if (!enabled) return 0
      const { results } = await db
        .prepare(pending)
        .bind(account, since)
        .all<Row>()
      for (const row of results) {
        if (!invitation.test(row.body)) {
          for (const channel of ['inbox', 'email'] as const) {
            const p = await readPreference(db, {
              accountId: account,
              recipientId: row.opened_by,
              category: 'support.reply',
              channel,
            })
            if (p.enabled)
              await q.enqueue({
                ...p,
                eventId: event(row),
                target: null,
                incidentId: null,
              })
          }
        }
        // Crash before marking is safe because both channel keys are stable.
        await db.prepare(complete).bind(Date.now(), row.id, row.ticket_id).run()
      }
      return results.length
    },
    async drain() {
      if (!enabled) return 0
      const { results } = await db
        .prepare(ready)
        .bind(account)
        .all<{ delivery_key: string }>()
      for (const row of results) await q.dispatch(row.delivery_key)
      return results.length
    },
  }
}
