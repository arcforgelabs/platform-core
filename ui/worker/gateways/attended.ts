// Trusted service boundary. The public API accepts a job ID only. Deployment
// adapters authenticate the operator, job issuer and host independently.
import type { Pool } from '../db'
import { gatewayTransaction } from '../pg/operations'
import {
  attendedStatus,
  checkAttendedGrant,
  type AttendedObservation,
  type AttendedTarget,
  type Grant,
} from '../support-grants'
import type { gatewayRecords } from './storage'

type Tx = ReturnType<typeof gatewayRecords>
type Binding = AttendedTarget & { computerId: string }
type Approval = { target: Binding; grant: Grant }
type Entry = Approval & {
  requestedAt: number
  openedAt: number | null
  closeRequestedAt: number | null
  closedAt: number | null
}

const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const valid = (s: string) =>
  typeof s === 'string' &&
  id.test(s) &&
  s !== '00000000-0000-0000-0000-000000000000'
class SessionError extends Error {}

// Never forward provider, storage or transport errors to the operator.
function guarded<R>(operation: (job: string) => Promise<R>) {
  return async (job: string) => {
    try {
      return await operation(job)
    } catch (error) {
      if (error instanceof SessionError) throw error
      throw new SessionError('attended session unverified')
    }
  }
}

function requireMatch(ok: boolean): asserts ok {
  if (!ok) throw new SessionError('attended session refused')
}

function deadline(grant: Grant) {
  return Math.min(Date.parse(grant.until!), Date.parse(grant.at) + 7200000)
}

function validate({ target, grant }: Approval, now: number) {
  checkAttendedGrant(grant, target, now)
  requireMatch(
    [
      target.staff,
      target.job,
      target.instance,
      target.boot,
      target.computerId,
    ].every(valid) &&
      Number.isSafeInteger(now) &&
      now < deadline(grant)
  )
}

// Do not persist arbitrary issuer fields, tokens or connection handles.
function snapshot({ target, grant }: Approval): Approval {
  const { account, box, staff, job, level, instance, boot, computerId } = target
  return {
    target: { account, box, staff, job, level, instance, boot, computerId },
    grant: {
      lane: 'deep',
      source: 'self',
      level,
      role: 'support-deep',
      scope: { kind: 'box', account, box },
      holders: [staff],
      at: grant.at,
      until: grant.until,
      reason: grant.reason.trim(),
      approval: { kind: 'yubikey-job', job, approver: staff },
    },
  }
}

function same(a: Binding, b: Binding) {
  return (
    a.account === b.account &&
    a.box === b.box &&
    a.computerId === b.computerId &&
    a.instance === b.instance &&
    a.boot === b.boot &&
    a.staff === b.staff &&
    a.job === b.job &&
    a.level === b.level
  )
}

// The supervisor serializes each machine locally. claim checks the live
// reservation and consumes the exact lease once. seal permanently fences
// even a delayed start. attach must enforce the absolute deadline locally,
// including when this process or its network connection disappears.
export type Supervisor<T> = {
  exclusive<R>(run: () => Promise<R>): Promise<R>
  enrollment(): Promise<
    Pick<Binding, 'account' | 'box' | 'computerId' | 'instance' | 'boot'>
  >
  claim(job: string): Promise<Approval | null>
  attach(target: Binding, deadline: number): Promise<T>
  seal(target: Binding): Promise<void>
  terminate(target: Binding): Promise<void>
  observe(target: Binding): Promise<AttendedObservation | null>
}

export function customerSessionManager<T>(
  host: Supervisor<T>,
  clock = Date.now
) {
  async function enrolled(t: Binding) {
    const h = await host.enrollment()
    requireMatch(
      h.account === t.account &&
        h.box === t.box &&
        h.computerId === t.computerId &&
        h.instance === t.instance &&
        h.boot === t.boot
    )
  }
  // Both operations are scoped to the same job and must be idempotent.
  // Run inside the host lock even when the caller loses its connection.
  async function shutdown(target: Binding) {
    await enrolled(target)
    try {
      await host.seal(target)
    } finally {
      await host.terminate(target)
    }
  }
  return {
    start(request: Approval) {
      return host.exclusive(async () => {
        const { target, grant } = request
        validate(request, clock())
        await enrolled(target)
        const lease = await host.claim(target.job)
        requireMatch(lease !== null && same(lease.target, target))
        try {
          validate(lease, clock())
          requireMatch(
            lease.grant.at === grant.at &&
              lease.grant.until === grant.until &&
              lease.grant.reason.trim() === grant.reason.trim()
          )
          await enrolled(target)
          validate(request, clock())
          const attaching = clock()
          const terminal = await host.attach(target, deadline(grant))
          requireMatch(terminal != null)
          const report = await host.observe(target)
          requireMatch(report !== null && report.observedAt >= attaching)
          requireMatch(
            attendedStatus(
              grant,
              { ...target, closeRequestedAt: null },
              report,
              clock()
            ) === 'open'
          )
          return terminal
        } catch {
          await shutdown(target)
          throw new SessionError('attended session did not open')
        }
      })
    },
    stop(target: Binding) {
      return host.exclusive(async () => {
        await shutdown(target)
        return host.observe(target)
      })
    },
    inspect(target: Binding) {
      return host.exclusive(async () => {
        await enrolled(target)
        return host.observe(target)
      })
    },
  }
}

type Services<T> = {
  // Bound to the authenticated operator and tenant by the service owner.
  account: string
  staff: string
  // Return only a fresh hardware-approved job with device policy satisfied.
  approved(job: string): Promise<Approval | null>
  transaction<R>(run: (tx: Tx) => Promise<R>): Promise<R>
  host: ReturnType<typeof customerSessionManager<T>>
  clock?: () => number
}

export function attendedGateway<T>(s: Services<T>) {
  const now = s.clock ?? Date.now
  const key = (job: string) => JSON.stringify(['attended', s.account, job])
  // Same key and serializable store as gateway lifecycle operations.
  const lock = (t: Binding) =>
    JSON.stringify(['active', s.account, t.computerId])
  const owner = (job: string) => 'attended:' + job

  async function read(tx: Tx, job: string) {
    requireMatch(valid(job))
    const row = await tx.get<Entry>(key(job))
    requireMatch(
      !!row &&
        row.target.account === s.account &&
        row.target.staff === s.staff &&
        row.target.job === job
    )
    if (row.closedAt === null)
      requireMatch((await tx.get(lock(row.target))) === owner(job))
    return row
  }

  async function close(job: string) {
    const row = await s.transaction(async (tx) => {
      const current = await read(tx, job)
      if (current.closeRequestedAt === null) {
        current.closeRequestedAt = now()
        await tx.put(key(job), current)
      }
      return current
    })
    if (row.closedAt !== null) return 'closed'
    const { target, grant, closeRequestedAt } = row
    const report = await s.host.stop(target)
    return s.transaction(async (tx) => {
      const latest = await read(tx, job)
      if (latest.closedAt !== null) return 'closed'
      const at = now()
      requireMatch(
        same(latest.target, target) &&
          latest.closeRequestedAt === closeRequestedAt &&
          attendedStatus(grant, { ...target, closeRequestedAt }, report, at) ===
            'closed'
      )
      await tx.put(key(job), { ...latest, closedAt: at })
      await tx.put(lock(target), null)
      return 'closed'
    })
  }

  async function open(job: string): Promise<T> {
    requireMatch(valid(job))
    const approved = await s.approved(job)
    requireMatch(
      !!approved &&
        approved.target.job === job &&
        approved.target.account === s.account &&
        approved.target.staff === s.staff
    )
    validate(approved, now())
    const request = snapshot(approved)
    const { target, grant } = request
    await s.transaction(async (tx) => {
      if ((await tx.get(key(job))) || (await tx.get(lock(target))))
        throw new SessionError('conflict')
      const requestedAt = now()
      validate(request, requestedAt)
      await tx.put(lock(target), owner(job))
      await tx.put<Entry>(key(job), {
        ...request,
        requestedAt,
        openedAt: null,
        closeRequestedAt: null,
        closedAt: null,
      })
    })
    try {
      const terminal = await s.host.start(request)
      await s.transaction(async (tx) => {
        const row = await read(tx, job)
        const openedAt = now()
        validate({ grant, target }, openedAt)
        requireMatch(
          row.closeRequestedAt === null &&
            row.openedAt === null &&
            same(row.target, target)
        )
        await tx.put(key(job), { ...row, openedAt })
      })
      return terminal
    } catch {
      // Never dispatch a second start. Unknown shutdown retains the lock.
      await close(job)
      throw new SessionError('attended session did not open')
    }
  }

  async function reconcile(job: string) {
    const row = await s.transaction((tx) => read(tx, job))
    if (row.closedAt !== null) return 'closed'
    if (
      row.closeRequestedAt !== null ||
      row.openedAt === null ||
      now() >= deadline(row.grant)
    )
      return close(job)
    let observed: AttendedObservation | null
    try {
      observed = await s.host.inspect(row.target)
    } catch {
      return close(job)
    }
    const latest = await s.transaction((tx) => read(tx, job))
    if (latest.closedAt !== null) return 'closed'
    if (latest.closeRequestedAt !== null) return close(job)
    requireMatch(same(latest.target, row.target))
    const status = attendedStatus(
      row.grant,
      { ...row.target, closeRequestedAt: null },
      observed,
      now()
    )
    if (status !== 'open') return close(job)
    return 'open'
  }
  return {
    open: guarded(open),
    close: guarded(close),
    reconcile: guarded(reconcile),
  }
}

// Bind once per authenticated operator request, using the same system
// pool and account namespace as lifecycle.ts. No browser-facing route.
export function persistentAttendedGateway<T>(
  system: Pool,
  services: Omit<Services<T>, 'transaction' | 'clock'>
) {
  return attendedGateway<T>({
    account: services.account,
    staff: services.staff,
    approved: services.approved,
    host: services.host,
    transaction: gatewayTransaction(system, services.account),
  })
}
