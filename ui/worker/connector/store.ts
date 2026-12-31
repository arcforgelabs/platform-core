// The console's two documents per box (migrations/0022_box_connector.sql):
// the wanted state that people change in the console, and the last report
// of the box connector. Both sides use these helpers: routes/connector.ts
// for people, connector-api.ts for the connector.
import type { ConsoleDb } from '../db'
import {
  CONTRACT_VERSION,
  ownerOf,
  type FieldName,
  type Fields,
  type Report,
  type ReportedFields,
} from './contract'

export type Wanted = {
  version: number
  fields: Fields
  updated_by: string
  updated_at: number
  name_revision?: { version: number; source: 'console' | 'gateway' }
}

export type Reported = {
  applied_version: number
  fields: ReportedFields
  results: Report['results']
  status: Report['status']
  reported_at: number
}

export class StaleError extends Error {}

type StoredStatus = Report['status'] & { sample_received_at?: number }

export async function readWanted(
  db: ConsoleDb,
  boxId: string
): Promise<Wanted | null> {
  const row = await db
    .prepare(
      'SELECT version, fields, updated_by, updated_at FROM box_wanted_state WHERE box_id = ?'
    )
    .bind(boxId)
    .first<{
      version: number
      fields: string
      updated_by: string
      updated_at: number
    }>()
  if (!row) return null
  const { _name_revision: name_revision, ...fields } = JSON.parse(
    row.fields
  ) as Fields & {
    _name_revision?: Wanted['name_revision']
  }
  return { ...row, fields, name_revision }
}

function readReportRow(db: ConsoleDb, boxId: string) {
  return db
    .prepare(
      'SELECT applied_version, fields, results, status, reported_at FROM box_reported_state WHERE box_id = ?'
    )
    .bind(boxId)
    .first<{
      applied_version: number
      fields: string
      results: string
      status: string
      reported_at: number
    }>()
}

export async function readReported(
  db: ConsoleDb,
  boxId: string
): Promise<Reported | null> {
  const row = await readReportRow(db, boxId)
  return row
    ? {
        applied_version: row.applied_version,
        fields: JSON.parse(row.fields) as ReportedFields,
        results: JSON.parse(row.results) as Report['results'],
        status: publicStatus(row.status),
        reported_at: row.reported_at,
      }
    : null
}

function publicStatus(text: string): Report['status'] {
  const { openclaw, connector, observed_at } = JSON.parse(text) as StoredStatus
  return {
    openclaw,
    connector,
    ...(observed_at === undefined ? {} : { observed_at }),
  }
}

function mergeFields(
  current: Fields | undefined,
  change: Partial<Record<FieldName, Fields[FieldName] | null>>
) {
  const fields: Record<string, unknown> = { ...current }
  for (const [name, value] of Object.entries(change)) {
    if (value === null) delete fields[name]
    else fields[name] = value
  }
  return fields as Fields
}

// Write the next version: the current fields with the change merged in
// (null drops a field). Two writers at once: the second sees a newer
// version than it read and gets StaleError, so no change is lost.
export async function changeWanted(
  db: ConsoleDb,
  accountId: string,
  boxId: string,
  change: Partial<Record<FieldName, Fields[FieldName] | null>>,
  by: string,
  now: number,
  expectedVersion?: number
): Promise<Wanted> {
  const current = await readWanted(db, boxId)
  if (expectedVersion !== undefined && current?.version !== expectedVersion)
    throw new StaleError('wanted state changed')
  const fields = mergeFields(current?.fields, change)
  const version = (current?.version ?? 0) + 1
  const name_revision: Wanted['name_revision'] =
    'agent.name' in change
      ? { version, source: 'console' }
      : current?.name_revision
  const text = JSON.stringify({ ...fields, _name_revision: name_revision })
  const result = current
    ? await db
        .prepare(
          `UPDATE box_wanted_state SET version = ?, fields = ?, updated_by = ?, updated_at = ?
            WHERE box_id = ? AND version = ?`
        )
        .bind(version, text, by, now, boxId, current.version)
        .run()
    : await db
        .prepare(
          `INSERT INTO box_wanted_state (box_id, account_id, version, fields, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(box_id) DO NOTHING`
        )
        .bind(boxId, accountId, version, text, by, now)
        .run()
  if (result.meta.changes !== 1) throw new StaleError('wanted state changed')
  return { version, fields, updated_by: by, updated_at: now, name_revision }
}

// Gateway time orders observations of the same version. Worker receipt time
// drives connection health. Compare and replace the exact row we inspected.
async function saveReport(
  db: ConsoleDb,
  boxId: string,
  report: Report,
  now: number
): Promise<string | null> {
  const observed = report.status.observed_at
  const status = JSON.stringify({ ...report.status, sample_received_at: now })
  const values = [
    report.applied_version,
    JSON.stringify(report.fields),
    JSON.stringify(report.results),
    status,
    now,
  ]
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = await readReportRow(db, boxId)
    if (!previous) {
      const result = await db
        .prepare(
          `INSERT INTO box_reported_state (box_id, applied_version, fields, results, status, reported_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(box_id) DO NOTHING`
        )
        .bind(boxId, ...values)
        .run()
      if (result.meta.changes) return status
      continue
    }
    const last = JSON.parse(previous.status) as StoredStatus
    const sampledAt = last.sample_received_at ?? previous.reported_at
    const previousObservation = last.observed_at ?? sampledAt
    const sameVersion = previous.applied_version === report.applied_version
    const old =
      previous.applied_version > report.applied_version ||
      (sameVersion &&
        (observed !== undefined
          ? previousObservation > sampledAt && observed > now
            ? observed <= previousObservation
            : Math.min(observed, now) <=
              Math.min(previousObservation, sampledAt)
          : report.applied_version !==
            ((await readWanted(db, boxId))?.version ?? 0)))
    if (old) {
      if (now <= previous.reported_at) return null
      const result = await db
        .prepare(
          `UPDATE box_reported_state SET reported_at = ?, status = ?
           WHERE box_id = ? AND reported_at = ? AND status = ? AND applied_version = ?`
        )
        .bind(
          now,
          last.sample_received_at === undefined
            ? JSON.stringify({ ...last, sample_received_at: sampledAt })
            : previous.status,
          boxId,
          previous.reported_at,
          previous.status,
          previous.applied_version
        )
        .run()
      if (result.meta.changes) return null
      continue
    }
    const result = await db
      .prepare(
        `UPDATE box_reported_state
         SET applied_version = ?, fields = ?, results = ?, status = ?, reported_at = ?
         WHERE box_id = ? AND applied_version = ? AND fields = ? AND results = ?
           AND status = ? AND reported_at = ?
           AND (? = 1 OR COALESCE((SELECT version FROM box_wanted_state WHERE box_id = ?), 0) = ?)`
      )
      .bind(
        ...values,
        boxId,
        previous.applied_version,
        previous.fields,
        previous.results,
        previous.status,
        previous.reported_at,
        Number(
          observed !== undefined ||
            previous.applied_version < report.applied_version
        ),
        boxId,
        report.applied_version
      )
      .run()
    if (result.meta.changes) return status
  }
  return null
}

// Keep the connector's report. A user-owned field that the box reports as
// "kept" (the user changed it in the box after the console's version) is
// the user's choice: it becomes the new wanted value, so the console never
// sets it back. A picture the console cannot copy (a web address, an emoji,
// none) drops the console's wish for the picture instead.
export async function keepReport(
  db: ConsoleDb,
  boxId: string,
  report: Report,
  now: number
): Promise<void> {
  const wanted = await readWanted(db, boxId)
  if (report.applied_version > (wanted?.version ?? 0))
    throw new StaleError('applied a version the console never wrote')
  const stored = await saveReport(db, boxId, report, now)
  if (!stored || !wanted || report.applied_version !== wanted.version) return
  const adopt: Partial<Record<FieldName, Fields[FieldName] | null>> = {}
  for (const [name, result] of Object.entries(report.results) as [
    FieldName,
    string,
  ][]) {
    if (result !== 'kept' || ownerOf(name) !== 'user') continue
    const value = report.fields[name]
    if (name === 'agent.picture') {
      const source = (value as { source?: string } | undefined)?.source
      adopt[name] =
        source === 'mascot' || source === 'custom'
          ? (value as Fields['agent.picture'])
          : null
    } else
      adopt[name] = value === undefined ? null : (value as Fields[FieldName])
  }
  const changed = Object.entries(adopt).filter(
    ([name, value]) =>
      JSON.stringify(wanted.fields[name as FieldName] ?? null) !==
      JSON.stringify(value)
  )
  if (!changed.length) return
  const version = wanted.version + 1
  const name_revision: Wanted['name_revision'] = changed.some(
    ([name]) => name === 'agent.name'
  )
    ? { version, source: 'gateway' }
    : wanted.name_revision
  const fields = mergeFields(wanted.fields, Object.fromEntries(changed))
  // A newer sample or a person changing the same box can invalidate this adoption.
  await db
    .prepare(
      `UPDATE box_wanted_state SET version = ?, fields = ?, updated_by = 'box', updated_at = ?
       WHERE box_id = ? AND version = ?
         AND EXISTS (SELECT 1 FROM box_reported_state WHERE box_id = ?
           AND applied_version = ? AND status = ? AND fields = ? AND results = ?)`
    )
    .bind(
      version,
      JSON.stringify({ ...fields, _name_revision: name_revision }),
      now,
      boxId,
      wanted.version,
      boxId,
      report.applied_version,
      stored,
      JSON.stringify(report.fields),
      JSON.stringify(report.results)
    )
    .run()
}

export function publicWanted(wanted: Wanted | null) {
  return wanted
    ? {
        contract: CONTRACT_VERSION,
        version: wanted.version,
        fields: wanted.fields,
      }
    : { contract: CONTRACT_VERSION, version: 0, fields: {} }
}
