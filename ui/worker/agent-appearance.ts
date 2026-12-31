import mascotSprites from '../src/components/mascots.json'
import shellColors from '../vendor/openclaw-lobsterdex/shell-colors.json'
import type { Claw, ClawRecord } from './claws'
import { connection } from './connector/health'
import type { ConsoleDb } from './db'

const palettes = Object.keys(shellColors)
const mascots = Object.keys(mascotSprites)

export async function savePlatformLabel(
  db: ConsoleDb,
  box: string,
  account: string,
  label: string | null
) {
  await db
    .prepare(
      `INSERT INTO agent_appearance (box_id, account_id, palette, label)
       VALUES (?, ?, ?, ?) ON CONFLICT(box_id) DO UPDATE SET label = excluded.label`
    )
    .bind(box, account, palettes[0], label)
    .run()
}

type StoredAppearance = {
  box_id: string
  style: 'lobster' | 'pixel'
  palette: string
  mascot: string | null
}

// D1 binds at most 100 parameters to one query, so a long IN list is asked
// for in parts.
const PART = 90
const marks = (part: string[]) => part.map(() => '?').join(', ')
async function inChunks<T>(
  values: string[],
  ask: (part: string[]) => Promise<{ results: T[] }>
): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < values.length; i += PART)
    out.push(...(await ask(values.slice(i, i + PART))).results)
  return out
}

type NameRow = {
  created_at: number | null
  reported_at: number | null
  status: string | null
  box_id: string
  label: string | null
  wanted: string | null
  reported: string | null
  results: string | null
  updated_by: string | null
  version: number | null
  applied_version: number | null
  style: StoredAppearance['style'] | null
  palette: string | null
  mascot: string | null
}

function readAgentRows(
  db: ConsoleDb,
  boxes: string[],
  connectorEnabled: boolean
) {
  return inChunks(boxes, (part) =>
    db
      .prepare(
        `WITH boxes(box_id) AS (VALUES ${part.map(() => '(?)').join(', ')})
         SELECT boxes.box_id, c.created_at, r.reported_at, r.status, a.label, w.fields AS wanted, r.fields AS reported, r.results,
                w.version, w.updated_by, r.applied_version, a.style, a.palette, a.mascot
         FROM boxes
         LEFT JOIN agent_appearance a ON a.box_id = boxes.box_id
         LEFT JOIN box_connectors c ON c.box_id = boxes.box_id AND ? = 1
         LEFT JOIN box_wanted_state w ON w.box_id = c.box_id
         LEFT JOIN box_reported_state r ON r.box_id = c.box_id`
      )
      .bind(...part, Number(connectorEnabled))
      .all<NameRow>()
  )
}

export async function readAgentNames(
  db: ConsoleDb,
  boxes: string[],
  connectorEnabled: boolean
) {
  return agentNames(await readAgentRows(db, boxes, connectorEnabled))
}

function agentNames(rows: NameRow[]) {
  return new Map(
    rows.map((row) => {
      const read = (text: string | null) =>
        text
          ? (JSON.parse(text) as Record<string, string>)['agent.name']
          : undefined
      const active = read(row.reported)
      const wanted = read(row.wanted)
      const state =
        !wanted || (active === wanted && row.updated_by === 'box')
          ? undefined
          : (row.version ?? 0) > (row.applied_version ?? 0)
            ? 'pending'
            : active !== wanted && read(row.results) === 'failed'
              ? 'failed'
              : undefined
      return [
        row.box_id,
        {
          label: active || row.label || undefined,
          ...(wanted && state ? { nameUpdate: { target: wanted, state } } : {}),
        } satisfies Partial<Pick<Claw, 'label' | 'nameUpdate'>>,
      ]
    })
  )
}

// D1 owns the assignment across users and browsers. Existing agents need one
// read, no write. Prefer unused characters per account; after all 49 are used,
// choose randomly among the least-used ones. The pixel mascot (one of 20) is
// picked the same way, so a new box gets a random one that its account does
// not have yet. The batch runs in order.
export async function withAppearances(
  db: ConsoleDb | undefined,
  claws: Claw[],
  records: ClawRecord[],
  connectorEnabled = false
): Promise<Claw[]> {
  if (!db || claws.length === 0) return claws
  const names = claws.map((c) => c.name)
  const select = () => readAgentRows(db, names, connectorEnabled)
  let saved = await select()
  const known = new Set(
    saved.filter((r) => r.palette !== null).map((r) => r.box_id)
  )
  const missing = claws.filter((c) => !known.has(c.name))
  // Agents saved before mascots existed (migration 0017).
  const bare = saved
    .filter((r) => known.has(r.box_id) && !r.mascot)
    .map((r) => r.box_id)
  if (missing.length || bare.length) {
    const account = (name: string) =>
      records.find((r) => r.name === name)?.account ?? 'legacy'
    // How often each palette and mascot is used in each account, counted
    // here so the boxes of one batch also get different ones. The same SQL
    // runs on D1 and Postgres (#1909).
    const accounts = [
      ...new Set([...missing.map((c) => c.name), ...bare].map(account)),
    ]
    const used = new Map<string, Map<string, number>>()
    const tally = (acct: string, kind: string, value: string | null) => {
      if (!value) return
      const key = `${acct}/${kind}`
      const m = used.get(key) ?? new Map<string, number>()
      m.set(value, (m.get(value) ?? 0) + 1)
      used.set(key, m)
    }
    const rows = await inChunks(accounts, (part) =>
      db
        .prepare(
          `SELECT account_id, palette, mascot FROM agent_appearance WHERE account_id IN (${marks(part)})`
        )
        .bind(...part)
        .all<{ account_id: string; palette: string; mascot: string | null }>()
    )
    for (const r of rows) {
      tally(r.account_id, 'palette', r.palette)
      tally(r.account_id, 'mascot', r.mascot)
    }
    // Randomly among the least-used.
    const pick = (acct: string, kind: string, from: readonly string[]) => {
      const m = used.get(`${acct}/${kind}`)
      const count = (v: string) => m?.get(v) ?? 0
      const least = Math.min(...from.map(count))
      const options = from.filter((v) => count(v) === least)
      const chosen = options[Math.floor(Math.random() * options.length)]
      tally(acct, kind, chosen)
      return chosen
    }
    await db.batch([
      ...missing.map((claw) => {
        const acct = account(claw.name)
        return db
          .prepare(
            `INSERT INTO agent_appearance (box_id, account_id, palette, mascot)
             VALUES (?, ?, ?, ?) ON CONFLICT(box_id) DO NOTHING`
          )
          .bind(
            claw.name,
            acct,
            pick(acct, 'palette', palettes),
            pick(acct, 'mascot', mascots)
          )
      }),
      ...bare.map((box) =>
        db
          .prepare(
            'UPDATE agent_appearance SET mascot = ? WHERE box_id = ? AND mascot IS NULL'
          )
          .bind(pick(account(box), 'mascot', mascots), box)
      ),
    ])
    // Re-read the persisted winner if another first request assigned it too.
    saved = await select()
  }
  const appearances = new Map<string, Omit<StoredAppearance, 'box_id'>>()
  for (const { box_id, style, palette, mascot } of saved)
    if (style && palette) appearances.set(box_id, { style, palette, mascot })
  const labels = agentNames(saved)
  const now = Date.now()
  const health = new Map(
    saved.map((r) => [
      r.box_id,
      connection(r.created_at, r.reported_at, r.status, now),
    ])
  )
  return claws
    .map((claw) => {
      const name = labels.get(claw.name)
      return {
        ...claw,
        label: name?.label ?? claw.label,
        nameUpdate: name?.nameUpdate,
        connection: health.get(claw.name),
        appearance: appearances.get(claw.name),
      }
    })
    .sort((a, b) => a.label.localeCompare(b.label))
}
