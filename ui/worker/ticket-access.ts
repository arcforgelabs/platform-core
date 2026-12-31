// An agent's access to support tickets (24 Nov 2026). Each level
// is none, read or write; write also reads, and lets the agent reply and
// close or open the ticket again. The levels, smallest first:
//   own      tickets this box's agent opened
//   for      tickets for this box, whoever opened them
//   boxes    named other boxes of the account: tickets they opened
//            (opened) or tickets for them (for)
//   anyBox   tickets for any box of the account
//   account  every ticket of the account, also tickets for no box
// The agent's access to a ticket is the highest level that matches it.
// The console holds this ceiling; an Owner or Admin sets it. The plugin on
// the box may narrow it, never widen it.
import { HttpError } from './authz'
import type { ConsoleDb } from './db'
import type { Ticket } from './support-tickets'

export type Level = 'none' | 'read' | 'write'

export type TicketAccess = {
  own: Level
  for: Level
  boxes: Record<string, { opened: Level; for: Level }>
  anyBox: Level
  account: Level
}

// No row yet: the agent may open tickets and follow its own.
export const DEFAULT_ACCESS: TicketAccess = {
  own: 'write',
  for: 'none',
  boxes: {},
  anyBox: 'none',
  account: 'none',
}

const RANK: Record<Level, number> = { none: 0, read: 1, write: 2 }
const LEVELS = Object.keys(RANK) as Level[]
const BOX_ID = /^[bc][0-9a-hjkmnp-tv-z]{5}$/
const MAX_BOXES = 50

const higher = (a: Level, b: Level): Level => (RANK[b] > RANK[a] ? b : a)

export const atLeast = (have: Level, need: Level) => RANK[have] >= RANK[need]

// The agent on box `self` and one ticket of its own account.
export function levelFor(
  access: TicketAccess,
  self: string,
  t: Pick<Ticket, 'box' | 'originBox'>
): Level {
  let level = access.account
  if (t.box) level = higher(level, access.anyBox)
  if (t.originBox === self) level = higher(level, access.own)
  if (t.box === self) level = higher(level, access.for)
  if (t.originBox && t.originBox !== self)
    level = higher(level, access.boxes[t.originBox]?.opened ?? 'none')
  if (t.box && t.box !== self)
    level = higher(level, access.boxes[t.box]?.for ?? 'none')
  return level
}

// May the agent open a ticket for `box` (null: no box)? It always opens
// the ticket itself, so it needs write on its own tickets; a ticket for
// another box also needs write on that box's tickets.
export function mayOpen(
  access: TicketAccess,
  self: string,
  box: string | null
): boolean {
  if (!atLeast(access.own, 'write')) return false
  if (box === null || box === self) return true
  return atLeast(levelFor(access, self, { box, originBox: null }), 'write')
}

function level(value: unknown, what: string): Level {
  if (value === undefined) return 'none'
  if (typeof value !== 'string' || !LEVELS.includes(value as Level))
    throw new HttpError(400, `${what} is none, read or write`)
  return value as Level
}

// The access a request sends (or the stored JSON), checked. boxes must be
// boxes of the account: `accountBoxes` lists them.
export function parseAccess(
  value: unknown,
  accountBoxes: ReadonlySet<string>,
  self: string
): TicketAccess {
  const keys = ['own', 'for', 'boxes', 'anyBox', 'account']
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw new HttpError(400, `send {${keys.join(', ')}}`)
  const v = value as Record<string, unknown>
  const boxes: TicketAccess['boxes'] = {}
  const raw = v.boxes ?? {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new HttpError(400, 'boxes is {<box ID>: {opened, for}}')
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > MAX_BOXES)
    throw new HttpError(400, `Name at most ${MAX_BOXES} boxes.`)
  for (const [box, b] of entries) {
    if (!BOX_ID.test(box) || box === self || !accountBoxes.has(box))
      throw new HttpError(400, `${box} is not another box of this account`)
    if (
      !b ||
      typeof b !== 'object' ||
      Array.isArray(b) ||
      Object.keys(b).some((k) => k !== 'opened' && k !== 'for')
    )
      throw new HttpError(400, 'each box is {opened, for}')
    const e = b as Record<string, unknown>
    const entry = {
      opened: level(e.opened, 'opened'),
      for: level(e.for, 'for'),
    }
    if (entry.opened !== 'none' || entry.for !== 'none') boxes[box] = entry
  }
  return {
    own: level(v.own, 'own'),
    for: level(v.for, 'for'),
    boxes,
    anyBox: level(v.anyBox, 'anyBox'),
    account: level(v.account, 'account'),
  }
}

export async function readAccess(
  db: ConsoleDb,
  box: string
): Promise<TicketAccess> {
  const row = await db
    .prepare('SELECT access FROM ticket_agent_access WHERE box_id = ?')
    .bind(box)
    .first<{ access: string }>()
  if (!row) return DEFAULT_ACCESS
  // Written only by saveAccess after parseAccess; read back as it is.
  return { ...DEFAULT_ACCESS, ...(JSON.parse(row.access) as TicketAccess) }
}

export async function saveAccess(
  db: ConsoleDb,
  account: string,
  box: string,
  access: TicketAccess,
  by: string,
  now = Date.now()
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ticket_agent_access (box_id, account_id, access, updated_by, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (box_id) DO UPDATE SET access = ?3, updated_by = ?4, updated_at = ?5`
    )
    .bind(box, account, JSON.stringify(access), by, now)
    .run()
}
