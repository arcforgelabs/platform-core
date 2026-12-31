import type { ConsoleDb } from '../db'

// A replay advances reported_at but does not replace the accepted sample.
export function connection(
  created: number | null,
  received: number | null,
  status: string | null,
  now: number
): 'connected' | 'unknown' | 'stale' | undefined {
  if (created == null) return undefined
  const at = status
    ? (JSON.parse(status).sample_received_at ?? received)
    : received
  if (!Number.isSafeInteger(at) || at < created || at > now) return 'unknown'
  return now - at < 180_000 ? 'connected' : 'stale'
}

export async function readConnection(db: ConsoleDb, box: string) {
  const row = await db
    .prepare(
      'SELECT c.created_at, r.reported_at, r.status FROM box_connectors c LEFT JOIN box_reported_state r ON r.box_id = c.box_id WHERE c.box_id = ?'
    )
    .bind(box)
    .first<{
      created_at: number
      reported_at: number | null
      status: string | null
    }>()
  return (
    row && connection(row.created_at, row.reported_at, row.status, Date.now())
  )
}
