import { ACCOUNT_ID } from '../access'
import { authorize } from '../authz'
import { json, type Route } from '../routes/context'
import type { Agent } from './contracts'
import { visible, type Scope } from './scope'

type Session = {
  accountId: string
  sessionId: string // Stable console ID, never an upstream key
  // Optional for adapters that already collapse to one observation.
  sequence?: number
  target: Agent & { scope: 'agent' }
  actor: { kind: 'member'; uid: string } | { kind: 'automation' | 'unknown' }
  lastActivity: number
  retainedUntil: number
  status: 'running' | 'completed' | 'failed' | 'unknown'
  currentUntil: number
}

type Tombstone = Pick<Session, 'accountId' | 'sessionId'> & {
  deleted: true
  sequence: number
}
export type Observation = Session | Tombstone

// A session ID is unique within an account, including across replacements.
// Apply the newest revision before filtering to avoid reviving stale work
// when a grant, a generation, the actor or the final status has changed.
function latest(account: string, rows: readonly Observation[]) {
  const selected = new Map<string, Observation>()
  for (const row of rows) {
    if (row.accountId !== account) continue
    if (
      typeof row.sessionId !== 'string' ||
      !row.sessionId ||
      row.sessionId.length > 128 ||
      !Number.isSafeInteger(row.sequence ?? 0) ||
      (row.sequence ?? 0) < 0
    )
      return null
    const previous = selected.get(row.sessionId)
    if (
      !previous ||
      (row.sequence ?? 0) > (previous.sequence ?? 0) ||
      ((row.sequence ?? 0) === (previous.sequence ?? 0) && 'deleted' in row)
    )
      selected.set(row.sessionId, row)
  }
  return selected.values()
}

// A bounded projection containing the latest observations, including any
// tombstones needed to resolve replay. null means no observation.
type Source = {
  enabled: boolean
  read(
    account: string,
    uid: string,
    from: number,
    until: number
  ): Promise<{
    sessions: readonly Observation[]
    observedAt: number
    // Explicit session permission for this viewer, independent of membership
    // administration. Unverified attribution must arrive as unknown.
    scopeFor(target: Session['target']): Scope | null
    canSeeMember(uid: string): boolean
  } | null>
}

const path = /^\/api\/accounts\/([a-z0-9]{6})\/session-activity$/
const day = 86400000
const pageSize = 50

// Only the position in this authorised result can resume a page. If it
// disappears, require a refresh rather than using an unscoped offset.
function cursor(key: string, row: { lastActivity: number; sessionId: string }) {
  const data = new TextEncoder().encode(
    JSON.stringify([key, row.lastActivity, row.sessionId])
  )

  return btoa(String.fromCharCode(...data))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

// Register alongside the legacy account audit route only after the release
// owner supplies the projection. Never use audit rows as a session fallback.
export function sessionActivity(source: Source): Route {
  return async (request, ctx) => {
    const match = path.exec(ctx.url.pathname)
    if (!match) return null
    const account = match[1]
    if (!source.enabled || !ACCOUNT_ID.test(account) || !ctx.dir)
      return json({ error: 'not found' }, 404)
    await authorize(ctx.dir, ctx.identity, account, 'account.read')
    if (request.method !== 'GET')
      return json({ error: 'method not allowed' }, 405)
    const uid = ctx.identity.uid
    const params = ctx.url.searchParams
    const from = Number(params.get('from'))
    const until = Number(params.get('until'))
    const actor = params.get('actor')
    const person = params.get('person')
    const agent = params.get('agent')
    const after = params.get('cursor')
    const current = params.get('current') ?? '0'
    if (
      (actor !== null &&
        (person !== null || !['automation', 'unknown'].includes(actor))) ||
      !params.has('from') ||
      !Number.isSafeInteger(from) ||
      from < 0 ||
      !Number.isSafeInteger(until) ||
      until <= from ||
      until > 8640000000000000 ||
      until - from > 90 * day ||
      !['0', '1'].includes(current) ||
      (after !== null && !/^[\w-]{1,1024}$/.test(after))
    )
      return json({ error: 'invalid' }, 400)

    const snapshot = await source.read(account, uid, from, until)
    if (!snapshot) return json({ error: 'unavailable' }, 503)
    const now = Date.now()
    const sessions = []
    const latestRows = latest(account, snapshot.sessions)
    if (
      !latestRows ||
      !Number.isSafeInteger(snapshot.observedAt) ||
      snapshot.observedAt < 0 ||
      snapshot.observedAt > now
    )
      return json({ error: 'unavailable' }, 503)
    for (const row of latestRows) {
      if ('deleted' in row) continue
      if (
        !['member', 'automation', 'unknown'].includes(row.actor.kind) ||
        !['running', 'completed', 'failed', 'unknown'].includes(row.status) ||
        (actor !== null && row.actor.kind !== actor) ||
        (row.actor.kind === 'member' &&
          (!row.actor.uid || typeof row.actor.uid !== 'string')) ||
        row.target.scope !== 'agent' ||
        !Number.isSafeInteger(row.retainedUntil) ||
        row.retainedUntil <= now ||
        !Number.isSafeInteger(row.lastActivity) ||
        row.lastActivity > now ||
        row.lastActivity < from ||
        row.lastActivity >= until ||
        (agent !== null && row.target.agentId !== agent) ||
        !visible(snapshot.scopeFor(row.target), account, uid, row.target, now)
      )
        continue
      const memberId = row.actor.kind === 'member' ? row.actor.uid : null
      if (
        (memberId !== null && !snapshot.canSeeMember(memberId)) ||
        (person !== null && person !== memberId)
      )
        continue
      const status =
        row.status === 'running' &&
        (!Number.isSafeInteger(row.currentUntil) || row.currentUntil <= now)
          ? 'unknown'
          : row.status
      if (current === '1' && status !== 'running') continue
      // No producer text, subjects, upstream IDs, prompts or tool input.
      sessions.push({
        sessionId: row.sessionId,
        agentId: row.target.agentId,
        lastActivity: row.lastActivity,
        status,
        actor: row.actor.kind,
        memberId,
      })
    }
    sessions.sort(
      (a, b) =>
        b.lastActivity - a.lastActivity ||
        (a.sessionId < b.sessionId ? -1 : a.sessionId === b.sessionId ? 0 : 1)
    )
    const filters = JSON.stringify([
      account,
      uid,
      from,
      until,
      agent,
      person,
      actor,
      current,
    ])
    const hash = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(filters)
    )
    const key = btoa(String.fromCharCode(...new Uint8Array(hash)))
    let start = 0
    if (after) {
      for (const row of sessions) {
        start++
        if (cursor(key, row) === after) break
      }
      if (start >= sessions.length) return json({ error: 'conflict' }, 409)
    }
    const counts: Record<string, number> = {}
    const present = new Set<string>()
    for (const row of sessions) {
      const date = new Date(row.lastActivity).toISOString().slice(0, 10)
      counts[date] = (counts[date] ?? 0) + 1
      if (row.status === 'running' && row.memberId) present.add(row.memberId)
    }
    const rows = sessions.slice(start, start + pageSize)
    const nextCursor =
      start + pageSize < sessions.length
        ? cursor(key, rows[rows.length - 1])
        : null
    return json({
      sessions: rows,
      total: sessions.length,
      counts,
      present: [...present],
      nextCursor,
      observedAt: snapshot.observedAt,
    })
  }
}
