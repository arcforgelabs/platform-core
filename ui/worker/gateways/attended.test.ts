import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { testPools } from '../pg/test-pool'
import type { AttendedTarget, Grant } from '../support-grants'
import {
  attendedGateway,
  customerSessionManager,
  persistentAttendedGateway,
  type Supervisor,
} from './attended'
import { gatewayRecords } from './storage'

const start = Date.parse('2026-01-01T00:00:00Z')
const hour = 3600000
const uid = (n: number) =>
  '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const target = {
  account: 'c00001',
  box: 'b00001',
  computerId: uid(1),
  instance: uid(2),
  boot: uid(3),
  job: uid(4),
  staff: uid(5),
  level: 'box.shell',
} as const
function grant(t: AttendedTarget): Grant {
  return {
    lane: 'deep',
    role: 'support-deep',
    source: 'self',
    level: t.level,
    scope: { kind: 'box', account: t.account, box: t.box },
    holders: [t.staff],
    at: new Date(start).toISOString(),
    until: new Date(start + 4 * hour).toISOString(),
    reason: 'Check storage',
    approval: { kind: 'yubikey-job', approver: t.staff, job: t.job },
  }
}
const databases: DatabaseSync[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})
function setup() {
  const db = new DatabaseSync(':memory:')
  databases.push(db)
  db.exec(readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8'))
  const tx = gatewayRecords(target.account, {
    read: async (sql, args) =>
      db.prepare(sql).get(...args) as { payload: string } | null,
    write: async (sql, args) => {
      db.prepare(sql).run(...args)
    },
  })
  let queue = Promise.resolve()
  function transaction<R>(run: (records: typeof tx) => Promise<R>) {
    const result = queue.then(async () => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const value = await run(tx)
        db.exec('COMMIT')
        return value
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
    queue = result.then(
      () => {},
      () => {}
    )
    return result
  }
  const state = {
    now: start,
    connected: false,
    grantActive: false,
    sealed: false,
  }
  const clock = () => state.now
  const approved = async (job: string) => {
    const t = { ...target, job }
    return { target: t, grant: { ...grant(t), extra: 'never store this' } }
  }
  const supervisor: Supervisor<string> = {
    exclusive: async (run) => run(),
    enrollment: async () => target,
    claim: vi.fn(async (job: string) => {
      if (state.sealed) return null
      state.grantActive = true
      return approved(job)
    }),
    attach: vi.fn(async () => {
      state.connected = true
      return 'terminal'
    }),
    seal: vi.fn(async () => {
      state.sealed = true
      state.grantActive = false
    }),
    terminate: vi.fn(async () => {
      state.connected = false
    }),
    observe: async (t) => ({
      ...t,
      observedAt: clock(),
      grantActive: state.grantActive,
      connected: state.connected,
    }),
  }
  const host = customerSessionManager(supervisor, clock)
  const services = {
    account: target.account,
    staff: target.staff,
    approved,
    transaction,
    host,
    clock,
  }
  const gateway = attendedGateway(services)
  const key = JSON.stringify(['attended', target.account, target.job])
  const lock = JSON.stringify(['active', target.account, target.computerId])
  return { supervisor, services, gateway, state, tx, key, lock }
}

it('records only job metadata, closes across a restart and refuses replay', async () => {
  const { gateway, services, tx, key, lock, state, supervisor } = setup()
  expect(await gateway.open(target.job)).toBe('terminal')
  expect(supervisor.attach).toHaveBeenCalledWith(target, start + 2 * hour)
  expect(await gateway.reconcile(target.job)).toBe('open')
  const row = await tx.get(key)
  expect(row).toMatchObject({
    grant: { reason: 'Check storage' },
    openedAt: start,
    closedAt: null,
  })
  expect(JSON.stringify(row)).not.toMatch(/terminal|never store this/)
  expect(await tx.get(lock)).toBeTruthy()
  state.now += 1000
  const fresh = attendedGateway(services)
  expect(await fresh.close(target.job)).toBe('closed')
  expect(await tx.get(key)).toMatchObject({ closedAt: state.now })
  expect(await tx.get(lock)).toBeNull()
  expect(await fresh.close(target.job)).toBe('closed')
  expect(supervisor.terminate).toHaveBeenCalledTimes(1)
  await expect(fresh.open(target.job)).rejects.toThrow('conflict')
})
it('honors the existing lifecycle reservation and keeps unrelated computers independent', async () => {
  const { tx, lock, gateway, supervisor } = setup()
  await tx.put(lock, uid(9))
  await expect(gateway.open(target.job)).rejects.toThrow('conflict')
  expect(supervisor.claim).not.toHaveBeenCalled()
  await tx.put(lock, null)
  await tx.put(JSON.stringify(['active', target.account, uid(8)]), uid(7))
  const results = await Promise.allSettled([
    gateway.open(target.job),
    gateway.open(uid(10)),
  ])
  expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(supervisor.attach).toHaveBeenCalledTimes(1)
})
it.each(['account', 'staff', 'job', 'level'] as const)(
  'refuses an unrelated %s before reservation',
  async (field) => {
    const { services, supervisor, tx, key } = setup()
    const a = await services.approved(target.job)
    const gateway = attendedGateway({
      ...services,
      approved: async () => ({
        ...a,
        target: {
          ...target,
          [field]: field === 'level' ? 'box.root' : uid(10),
        },
      }),
    })
    await expect(gateway.open(target.job)).rejects.toThrow()
    expect(await tx.get(key)).toBeUndefined()
    expect(supervisor.claim).not.toHaveBeenCalled()
  }
)
it('does not trust the gateway to supply a host lease', async () => {
  const { supervisor, gateway, state } = setup()
  supervisor.claim = async () => null
  await expect(gateway.open(target.job)).rejects.toThrow()
  expect(supervisor.attach).not.toHaveBeenCalled()
  expect(state.sealed).toBe(true)
})
it.each(['computerId', 'instance', 'boot', 'box', 'account'])(
  'refuses a replacement %s and holds for reconciliation',
  async (field) => {
    const { gateway, supervisor, tx, lock } = setup()
    supervisor.enrollment = async () => ({ ...target, [field]: uid(10) })
    await expect(gateway.open(target.job)).rejects.toThrow()
    expect(supervisor.attach).not.toHaveBeenCalled()
    expect(supervisor.terminate).not.toHaveBeenCalled()
    expect(await tx.get(lock)).toBeTruthy()
  }
)
it('rechecks the boot after claiming the lease', async () => {
  const { supervisor, services, gateway } = setup()
  supervisor.claim = async (job) => {
    supervisor.enrollment = async () => ({ ...target, boot: uid(20) })
    return services.approved(job)
  }
  await expect(gateway.open(target.job)).rejects.toThrow()
  expect(supervisor.attach).not.toHaveBeenCalled()
})
it('cleans up a partial start without replay or leaking a transport error', async () => {
  const { gateway, supervisor, state, tx, lock } = setup()
  supervisor.attach = vi.fn(async () => {
    state.connected = true
    throw new Error('transport detail')
  })
  await expect(gateway.open(target.job)).rejects.toThrow('did not open')
  expect(state).toMatchObject({
    connected: false,
    grantActive: false,
    sealed: true,
  })
  expect(await tx.get(lock)).toBeNull()
  expect(supervisor.attach).toHaveBeenCalledTimes(1)
})
it('withdraws access at the two-hour deadline even if approval lasts longer', async () => {
  const { gateway, state } = setup()
  await gateway.open(target.job)
  state.now += 2 * hour
  expect(await gateway.reconcile(target.job)).toBe('closed')
  expect(state.connected).toBe(false)
})
it('tries termination even if withdrawal fails and keeps the reservation', async () => {
  const { gateway, supervisor, tx, lock } = setup()
  await gateway.open(target.job)
  supervisor.seal = async () => {
    throw new Error('unconfirmed')
  }
  await expect(gateway.close(target.job)).rejects.toThrow()
  expect(supervisor.terminate).toHaveBeenCalledTimes(1)
  expect(await tx.get(lock)).toBeTruthy()
})
it('only releases after a matching fresh report verifies shutdown', async () => {
  const { gateway, supervisor, tx, lock, state } = setup()
  await gateway.open(target.job)
  const observe = supervisor.observe
  state.now += 1000
  supervisor.observe = async (t) => ({
    ...t,
    observedAt: start,
    connected: false,
    grantActive: false,
  })
  await expect(gateway.close(target.job)).rejects.toThrow()
  expect(await tx.get(lock)).toBeTruthy()
  supervisor.observe = observe
  expect(await gateway.reconcile(target.job)).toBe('closed')
  expect(await tx.get(lock)).toBeNull()
})
it('cannot close another operator’s job or release a replacement reservation', async () => {
  const { gateway, services, supervisor, tx, lock } = setup()
  await gateway.open(target.job)
  await expect(
    attendedGateway({ ...services, staff: uid(6) }).close(target.job)
  ).rejects.toThrow()
  expect(supervisor.seal).not.toHaveBeenCalled()
  await tx.put(lock, uid(7))
  await expect(gateway.close(target.job)).rejects.toThrow()
  expect(await tx.get(lock)).toBe(uid(7))
})

it('seals a delayed start if manual closure wins the race', async () => {
  const { services, gateway, supervisor, state, tx, key } = setup()
  let release!: () => void
  let notify!: () => void
  const waiting = new Promise<void>((resolve) => {
    notify = resolve
  })
  const delivery = new Promise<void>((resolve) => {
    release = resolve
  })
  const handler = attendedGateway({
    ...services,
    host: {
      ...services.host,
      async start(request) {
        notify()
        await delivery
        return services.host.start(request)
      },
    },
  })
  const opening = handler.open(target.job)
  await waiting
  expect(await gateway.close(target.job)).toBe('closed')
  release()
  await expect(opening).rejects.toThrow()
  expect(state.sealed).toBe(true)
  expect(supervisor.attach).not.toHaveBeenCalled()
  expect(await tx.get(key)).toMatchObject({ openedAt: null, closedAt: start })
})

it('keeps the shorter grant deadline and never extends it on restart', async () => {
  const { services, supervisor, state } = setup()
  const current = await services.approved(target.job)
  current.grant.until = new Date(start + hour).toISOString()
  const approved = async () => current
  supervisor.claim = async () => {
    state.grantActive = true
    return approved()
  }
  const handler = () => attendedGateway({ ...services, approved })
  await handler().open(target.job)
  expect(supervisor.attach).toHaveBeenCalledWith(target, start + hour)
  state.now += hour
  expect(await handler().reconcile(target.job)).toBe('closed')
})

it('requires the same privilege on both sides, including for a root job', async () => {
  const { services, supervisor } = setup()
  const elevated = { ...target, level: 'box.root' as const }
  const approved = async () => ({ target: elevated, grant: grant(elevated) })
  await expect(
    attendedGateway({ ...services, approved }).open(target.job)
  ).rejects.toThrow()
  expect(supervisor.attach).not.toHaveBeenCalled()
})

it('does not start a job when the approval service refuses it', async () => {
  const { services, supervisor, tx, key } = setup()
  const handler = attendedGateway({ ...services, approved: async () => null })
  await expect(handler.open(target.job)).rejects.toThrow()
  expect(await tx.get(key)).toBeUndefined()
  expect(supervisor.claim).not.toHaveBeenCalled()
})

it('fails closed when inspection throws', async () => {
  const { gateway, state, services } = setup()
  await gateway.open(target.job)
  services.host.inspect = async () => {
    throw new Error('internal failure')
  }
  expect(await gateway.reconcile(target.job)).toBe('closed')
  expect(state).toMatchObject({ connected: false, grantActive: false })
})

it('keeps a failed cleanup reserved and hides both transport errors', async () => {
  const { gateway, supervisor, tx, lock, key } = setup()
  supervisor.attach = async () => {
    throw new Error('internal attach')
  }
  supervisor.terminate = async () => {
    throw new Error('internal transport')
  }
  await expect(gateway.open(target.job)).rejects.toThrow(
    /^attended session unverified$/
  )
  await expect(gateway.close(target.job)).rejects.toThrow(
    /^attended session unverified$/
  )
  expect(await tx.get(lock)).toBeTruthy()
  expect(await tx.get(key)).toMatchObject({
    openedAt: null,
    closeRequestedAt: start,
    closedAt: null,
  })
})

it('never reports open from an observation overtaken by closure', async () => {
  const { services, gateway } = setup()
  await gateway.open(target.job)
  const inspect = services.host.inspect
  services.host.inspect = async (t) => {
    const old = await inspect(t)
    await gateway.close(target.job)
    return old
  }
  expect(await gateway.reconcile(target.job)).toBe('closed')
})

it('cleans up on the host if attachment fails before the gateway receives a reply', async () => {
  const { supervisor, services, state } = setup()
  supervisor.attach = async () => {
    state.connected = true
    throw new Error('interrupted')
  }
  await expect(
    services.host.start(await services.approved(target.job))
  ).rejects.toThrow('did not open')
  expect(state).toMatchObject({
    sealed: true,
    connected: false,
    grantActive: false,
  })
})

it('withholds the handle when the connection report predates attachment', async () => {
  const { supervisor, gateway, state } = setup()
  state.now += 1000
  const observe = supervisor.observe
  supervisor.observe = async (t) =>
    state.connected
      ? { ...t, observedAt: start, grantActive: true, connected: true }
      : observe(t)
  await expect(gateway.open(target.job)).rejects.toThrow('did not open')
  expect(state.connected).toBe(false)
})

it('persists a single approved session across service instances with the system Postgres pool', async () => {
  const pools = await testPools()
  try {
    const { supervisor, state } = setup()
    const at = Date.now() - 1000
    const approved = async () => ({
      target,
      grant: {
        ...grant(target),
        at: new Date(at).toISOString(),
        until: new Date(at + hour).toISOString(),
      },
    })
    supervisor.claim = async () => {
      state.grantActive = true
      return approved()
    }
    supervisor.observe = async (t) => ({
      ...t,
      observedAt: Date.now(),
      connected: state.connected,
      grantActive: state.grantActive,
    })
    const services = {
      account: target.account,
      staff: target.staff,
      host: customerSessionManager(supervisor),
      approved,
    }
    const gateway = () => persistentAttendedGateway(pools.system, services)
    await expect(
      persistentAttendedGateway(pools.app, services).open(target.job)
    ).rejects.toThrow()
    expect(supervisor.attach).not.toHaveBeenCalled()
    expect(await gateway().open(target.job)).toBe('terminal')
    expect(await gateway().close(target.job)).toBe('closed')
    await expect(gateway().open(target.job)).rejects.toThrow('conflict')
    expect(supervisor.attach).toHaveBeenCalledTimes(1)
  } finally {
    await pools.pg.close()
  }
}, 30000)
