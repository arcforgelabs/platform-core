import { installation } from './installation'

// Server-side Console adapter. IDs must come from verified context.
// The runner rechecks live membership, owner and grant before reading or releasing.
type Statement = {
  bind(...values: unknown[]): Statement
  first<T>(): Promise<T | null>
  run(): Promise<{ meta: { changes: number } }>
}
type Db = { prepare(sql: string): Statement }
const action = 'support.channels.status'
const box = installation.diagnosticsBox
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
type Scope = { account: string; box: string }
export type Job = Scope & {
  id: string
  action: string
  staff_subject: string
  grant_id: string
  issued_ms: number
  expires_ms: number
}
type Authority = {
  // Resolve current ownership, verified actor and permission from the request.
  // Resolve staff from the authoritative support group, never from box roles.
  customer(scope: Scope): Promise<string>
  support(scope: Scope): Promise<string>
}
function requireScope(scope: Scope) {
  if (scope.box !== box || !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(scope.account))
    throw new Error('outside pilot')
}
function checked(id: string) {
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    id === '00000000-0000-0000-0000-000000000000'
  )
    throw new Error('missing identity')
  return id
}
async function changed(statement: Statement) {
  if ((await statement.run()).meta.changes !== 1) throw new Error('refused')
}

export function diagnostics(db: Db, auth: Authority, clock = Date.now) {
  return {
    async open(scope: Scope, until: number, previous: string | null) {
      requireScope(scope)
      const actor = checked(await auth.customer(scope))
      const now = clock()
      if (
        !Number.isSafeInteger(until) ||
        until <= now ||
        until - now > 604800000
      )
        throw new Error('invalid end')
      const id = crypto.randomUUID()
      // Compare and swap. End and renewal cannot silently overwrite a newer grant.
      if (previous === null) {
        await changed(
          db
            .prepare(
              'INSERT INTO rpc_grants (account_id, box_id, id, action, approved_by, starts_ms, ends_ms) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
            )
            .bind(scope.account, box, id, action, actor, now, until)
        )
      } else {
        await changed(
          db
            .prepare(
              'UPDATE rpc_grants SET id=?, approved_by=?, starts_ms=?, ends_ms=?, ended_ms=NULL WHERE account_id=? AND box_id=? AND action=? AND id=?'
            )
            .bind(
              id,
              actor,
              now,
              until,
              scope.account,
              box,
              action,
              checked(previous)
            )
        )
      }
      return id
    },
    async end(scope: Scope, grant: string) {
      requireScope(scope)
      await auth.customer(scope).then(checked)
      // Rotate the version so an in-flight renewal loses its compare-and-swap.
      const tombstone = crypto.randomUUID()
      await changed(
        db
          .prepare(
            'UPDATE rpc_grants SET id=?, ended_ms=? WHERE account_id=? AND box_id=? AND action=? AND id=? AND ended_ms IS NULL'
          )
          .bind(tombstone, clock(), scope.account, box, action, checked(grant))
      )
      return tombstone
    },
    async issue(scope: Scope, grant: string, until: number): Promise<Job> {
      requireScope(scope)
      const staff = checked(await auth.support(scope))
      const now = clock()
      if (!Number.isSafeInteger(until) || until <= now)
        throw new Error('invalid end')
      const expires = Math.min(now + 60000, until)
      const id = crypto.randomUUID()
      await changed(
        db
          .prepare(
            'INSERT INTO rpc_jobs (id,account_id,box_id,action,grant_id,staff_subject,issued_ms,expires_ms) SELECT ?,account_id,box_id,action,id,?,?,? FROM rpc_grants WHERE account_id=? AND box_id=? AND action=? AND id=? AND ended_ms IS NULL AND starts_ms<=? AND ends_ms=?'
          )
          .bind(
            id,
            staff,
            now,
            expires,
            scope.account,
            box,
            action,
            checked(grant),
            now,
            until
          )
      )
      return {
        id,
        account: scope.account,
        box,
        action,
        grant_id: grant,
        staff_subject: staff,
        issued_ms: now,
        expires_ms: expires,
      }
    },
  }
}

// Trusted runner endpoint only. The atomic UPDATE is the single winner.
// Never reset claimed_ms on timeout. A new check requires a new job ID.
export async function claim(db: Db, job: Job, now = Date.now()) {
  requireScope(job)
  if (job.action !== action || !Number.isSafeInteger(now)) return false
  const result = await db
    .prepare(
      'UPDATE rpc_jobs SET claimed_ms=? WHERE id=? AND account_id=? AND box_id=? AND action=? AND grant_id=? AND staff_subject=? AND issued_ms=? AND expires_ms=? AND claimed_ms IS NULL AND issued_ms<=? AND expires_ms>? AND EXISTS (SELECT 1 FROM rpc_grants g WHERE g.account_id=rpc_jobs.account_id AND g.box_id=rpc_jobs.box_id AND g.action=rpc_jobs.action AND g.id=rpc_jobs.grant_id AND g.ended_ms IS NULL AND g.starts_ms<=? AND g.ends_ms>=rpc_jobs.expires_ms)'
    )
    .bind(
      now,
      checked(job.id),
      job.account,
      box,
      action,
      checked(job.grant_id),
      checked(job.staff_subject),
      job.issued_ms,
      job.expires_ms,
      now,
      now,
      now
    )
    .run()
  return result.meta.changes === 1
}

// The caller must verify the runner identity and fetch current directory
// information independently. Never accept these answers from a job payload.
type Directory = {
  owner(box: string): Promise<string>
  supportMember(subject: string): Promise<boolean>
}
export async function current(
  db: Db,
  directory: Directory,
  job: Job,
  clock = Date.now
) {
  requireScope(job)
  const owner = await directory.owner(box)
  if (
    owner !== job.account ||
    (await directory.supportMember(checked(job.staff_subject))) !== true
  )
    throw new Error('access ended')
  const now = clock()
  const grant = await db
    .prepare(
      'SELECT g.account_id, g.box_id, g.id, g.action, g.starts_ms, g.ends_ms, j.staff_subject FROM rpc_grants g JOIN rpc_jobs j ON j.grant_id=g.id AND j.account_id=g.account_id AND j.box_id=g.box_id AND j.action=g.action WHERE j.id=? AND j.account_id=? AND j.box_id=? AND j.action=? AND j.grant_id=? AND j.staff_subject=? AND j.issued_ms=? AND j.expires_ms=? AND j.claimed_ms IS NOT NULL AND j.expires_ms>? AND g.ended_ms IS NULL AND g.starts_ms<=? AND g.ends_ms>?'
    )
    .bind(
      checked(job.id),
      owner,
      box,
      action,
      checked(job.grant_id),
      job.staff_subject,
      job.issued_ms,
      job.expires_ms,
      now,
      now,
      now
    )
    .first<{
      account_id: string
      box_id: string
      id: string
      action: string
      starts_ms: number
      ends_ms: number
      staff_subject: string
    }>()
  if (!grant || job.action !== action) throw new Error('access ended')
  return {
    owner_account: owner,
    box,
    grant_account: grant.account_id,
    grant_box: grant.box_id,
    grant_id: grant.id,
    action: grant.action,
    starts_ms: grant.starts_ms,
    ends_ms: grant.ends_ms,
    customer_authorized: true,
    verified_staff_subject: grant.staff_subject,
    current_support_member: true,
  }
}

// Preserve evidence after cancellation. No result or customer data belongs
// in this log. Resolve staff, grant, and action from the immutable job row.
export async function record(
  db: Db,
  job: Job,
  outcome: string,
  now = Date.now()
) {
  requireScope(job)
  if (
    job.action !== action ||
    !['claimed', 'checked', 'withheld'].includes(outcome)
  )
    throw new Error('invalid outcome')
  await changed(
    db
      .prepare(
        `INSERT INTO rpc_events (account_id, box_id, job_id, outcome, at_ms)
     SELECT account_id, box_id, id, ?, ? FROM rpc_jobs
     WHERE id=? AND account_id=? AND box_id=? AND action=? AND grant_id=?
       AND staff_subject=? AND issued_ms=? AND expires_ms=? AND claimed_ms IS NOT NULL`
      )
      .bind(
        outcome,
        now,
        checked(job.id),
        job.account,
        box,
        action,
        checked(job.grant_id),
        checked(job.staff_subject),
        job.issued_ms,
        job.expires_ms
      )
  )
}
