import type { ConsoleDb } from '../db'
import type { Preference } from './contracts'
import type { notifications } from './delivery'

type Store = Parameters<typeof notifications>[0]['store']
type Entry = NonNullable<Awaited<ReturnType<Store['update']>>>

// Only system connections can read the delivery ledger. Each conditional
// write competes on the revision read by this attempt, never on wall time.
export function noticeStore(db: ConsoleDb, account: string): Store {
  return {
    async update(key, change) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const row = await db
          .prepare(selectDelivery)
          .bind(account, key)
          .first<{ revision: string; entry_json: string }>()
        const current: Entry | null = row ? JSON.parse(row.entry_json) : null
        if (current && current.delivery.accountId !== account)
          throw new Error('Invalid account')
        const next = change(current)
        if (next === current) return current
        if (!next || next.delivery.accountId !== account)
          throw new Error('Invalid delivery')
        const revision = crypto.randomUUID()
        const params = [
          revision,
          next.state,
          JSON.stringify(next),
          Date.now(),
          account,
          key,
        ]
        const result = row
          ? await db
              .prepare(replaceDelivery)
              .bind(...params, row.revision)
              .run()
          : await db
              .prepare(insertDelivery)
              .bind(...params, next.delivery.category)
              .run()
        if (result.meta.changes === 1) return next
      }
      throw new Error('Concurrent delivery change')
    },
  }
}

type Selector = Pick<
  Preference,
  'accountId' | 'recipientId' | 'category' | 'channel'
>
function identity(p: Selector) {
  return [p.accountId, p.recipientId, p.category, p.channel]
}

export async function readPreference(
  db: ConsoleDb,
  p: Selector
): Promise<Preference> {
  const row = await db
    .prepare(selectPreference)
    .bind(...identity(p))
    .first<{ enabled: number; revision: string }>()
  const { accountId, recipientId, category, channel } = p
  return {
    version: 1,
    accountId,
    recipientId,
    category,
    channel,
    enabled: row?.enabled === 1,
    preferenceRevision: row?.revision ?? 'new',
  }
}

export async function savePreference(db: ConsoleDb, p: Preference) {
  const revision = crypto.randomUUID()
  const result =
    p.preferenceRevision === 'new'
      ? await db
          .prepare(insertPreference)
          .bind(...identity(p), Number(p.enabled), revision)
          .run()
      : await db
          .prepare(replacePreference)
          .bind(
            Number(p.enabled),
            revision,
            ...identity(p),
            p.preferenceRevision
          )
          .run()
  return result.meta.changes === 1
    ? { ...p, preferenceRevision: revision }
    : null
}

const selectDelivery =
  'SELECT revision, entry_json FROM notice_delivery WHERE account_id = ? AND delivery_key = ?'

const replaceDelivery =
  'UPDATE notice_delivery SET revision = ?, state = ?, entry_json = ?, updated_at = ? WHERE account_id = ? AND delivery_key = ? AND revision = ?'

const insertDelivery =
  'INSERT INTO notice_delivery (revision,state,entry_json,updated_at,account_id,delivery_key,category) VALUES (?,?,?,?,?,?,?) ON CONFLICT (account_id,delivery_key) DO NOTHING'

const selectPreference =
  'SELECT enabled,revision FROM notice_preferences WHERE account_id = ? AND recipient_id = ? AND category = ? AND channel = ?'

const insertPreference =
  'INSERT INTO notice_preferences (account_id,recipient_id,category,channel,enabled,revision) VALUES (?,?,?,?,?,?) ON CONFLICT (account_id,recipient_id,category,channel) DO NOTHING'

const replacePreference =
  'UPDATE notice_preferences SET enabled = ?, revision = ? WHERE account_id = ? AND recipient_id = ? AND category = ? AND channel = ? AND revision = ?'
