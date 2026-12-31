import { serviceClientId, AccessError } from '../access'
import { HttpError } from '../authz'
import { type Pool } from '../db'
import { gatewayTransaction } from '../pg/operations'
import { json } from '../routes/context'
import type { HostOrders } from '../routes/host-orders'
import { connectHost } from './host-delivery'

type Services = Parameters<typeof connectHost>[0]
type Tx = Parameters<Services['current']>[0]
type Order = Parameters<
  ReturnType<typeof connectHost>['allocator']['authorize']
>[0]
type Assignment = {
  accountId: string
  clientId: string
  computerId: string
  generation: number
  ownerId: string
  label: string
}
type Session = {
  id: string
  clientId: string
  ownerId: string
  expiresAt: number
  code: string
  attempts: number
  confirmed: boolean
}
const key = (account: string, a: Assignment) =>
  JSON.stringify(['host-session-v1', account, a.computerId, a.generation])
const denied = () => new HttpError(403, 'forbidden')

// Private per-account service. The directory supplies only active Host
// assignments with current owner rights. Never infer Host access from a
// Cloud box token or issue machine credentials from a browser session.
export function persistentHost(
  account: string,
  system: Pool,
  services: Omit<Services, 'transaction'> & {
    access: Parameters<typeof serviceClientId>[1]
    assignments(tx: Tx): Promise<Assignment[]>
  }
) {
  const transaction = gatewayTransaction(system, account)
  async function directory(tx: Tx) {
    const rows = await services.assignments(tx)
    if (
      rows.some(
        (r) =>
          r.accountId !== account ||
          !r.ownerId ||
          !r.clientId ||
          !Number.isSafeInteger(r.generation) ||
          r.generation < 1 ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(r.computerId)
      ) ||
      new Set(rows.map((r) => r.clientId)).size !== rows.length ||
      new Set(rows.map((r) => r.computerId)).size !== rows.length
    )
      throw denied()
    return rows
  }
  async function session(tx: Tx, a: Assignment) {
    const value = await tx.get<Session>(key(account, a))
    return value?.clientId === a.clientId && value.ownerId === a.ownerId
      ? value
      : null
  }
  async function machine(tx: Tx, clientId: string) {
    const a = (await directory(tx)).find((r) => r.clientId === clientId)
    if (!a) throw denied()
    return a
  }
  async function connected(
    tx: Tx,
    actorId: string,
    computerId: string,
    generation: number
  ) {
    const a = (await directory(tx)).find(
      (r) =>
        r.ownerId === actorId &&
        r.computerId === computerId &&
        r.generation === generation
    )
    return !!a && !!(await session(tx, a))?.confirmed
  }
  const host = connectHost({
    ...services,
    transaction,
    local: {
      ...services.local,
      async allowed(r, job) {
        const p = r.placement
        return (
          r.accountId === account &&
          p.kind === 'local' &&
          (await transaction((tx) =>
            connected(tx, r.actorId, p.computerId, p.generation)
          )) &&
          (await services.local.allowed(r, job))
        )
      },
    },
    async current(tx, job) {
      const p = job.quote.placement
      return (
        job.quote.accountId === account &&
        p.kind === 'local' &&
        (await connected(tx, job.quote.actorId, p.computerId, p.generation)) &&
        (await services.current(tx, job))
      )
    },
  })
  const orders: HostOrders = {
    ...host.orders,
    async load(user) {
      if (user.accountId !== account) throw denied()
      const data = await host.orders.load(user)
      return transaction(async (tx) => {
        const computers: typeof data.computers = []
        const signIns = []
        for (const a of await directory(tx)) {
          if (a.ownerId !== user.actorId) continue
          const s = await session(tx, a)
          if (!s) continue
          if (s.confirmed)
            computers.push(
              ...data.computers.filter(
                (c) =>
                  c.computerId === a.computerId && c.generation === a.generation
              )
            )
          else if (s.expiresAt > Date.now())
            signIns.push({ id: s.id, label: a.label, expiresAt: s.expiresAt })
        }
        return { ...data, computers, signIns }
      })
    },
    async confirmComputer(user, id, code) {
      if (user.accountId !== account) throw denied()
      const ok = await transaction(async (tx) => {
        for (const a of await directory(tx)) {
          if (a.ownerId !== user.actorId) continue
          const s = await session(tx, a)
          if (s?.id !== id) continue
          if (s.confirmed) return true
          if (s.expiresAt <= Date.now()) throw new HttpError(409, 'expired')
          if (s.attempts >= 5) throw denied()
          if (s.code !== code) {
            await tx.put(key(account, a), { ...s, attempts: s.attempts + 1 })
            return false
          }
          await tx.put(key(account, a), { ...s, confirmed: true, code: '' })
          return true
        }
        throw denied()
      })
      if (!ok) throw denied()
    },
  }
  // Mounted only by a separately approved Host connector. The Access audience
  // and the private account routing are configuration, never request fields.
  async function relay(request: Request) {
    try {
      const action = new URL(request.url).pathname
      if (
        request.method !== 'POST' ||
        !['/host/sign-in', '/host/poll', '/host/staged'].includes(action)
      )
        return json({ error: 'not found' }, 404)
      const client = await serviceClientId(request, services.access)
      if (action === '/host/sign-in') {
        return json(
          await transaction(async (tx) => {
            const a = await machine(tx, client)
            let s = await session(tx, a)
            if (!s || (!s.confirmed && s.expiresAt <= Date.now())) {
              s = {
                id: crypto.randomUUID(),
                clientId: client,
                ownerId: a.ownerId,
                code: crypto.randomUUID().slice(0, 8),
                attempts: 0,
                confirmed: false,
                expiresAt: Date.now() + 300000,
              }
              await tx.put(key(account, a), s)
            }
            return s.confirmed
              ? {
                  state: 'connected',
                  account,
                  computerId: a.computerId,
                  generation: a.generation,
                }
              : {
                  state: 'pending',
                  computerId: a.computerId,
                  generation: a.generation,
                  account,
                  label: a.label,
                  code: s.code,
                  expiresAt: s.expiresAt,
                }
          })
        )
      }
      const a = await transaction((tx) => machine(tx, client))
      const device = {
        account_id: account,
        computer_id: a.computerId,
        generation: a.generation,
      }
      const guard = async (tx: Tx) => {
        const active = await machine(tx, client)
        if (
          active.computerId !== a.computerId ||
          active.generation !== a.generation ||
          active.ownerId !== a.ownerId ||
          !(await session(tx, active))?.confirmed
        )
          throw denied()
      }
      if (action === '/host/poll')
        return json({ order: await host.device.poll(device, guard) })
      const body = await request.json<Order>().catch(() => null)
      if (
        !body ||
        typeof body.operation_id !== 'string' ||
        body.operation_id.length !== 36
      )
        return json({ error: 'invalid receipt' }, 400)
      await host.device.staged(device, body, guard)
      return json({ ok: true })
    } catch (e) {
      if (e instanceof AccessError) return json({ error: 'not signed in' }, 401)
      if (
        e instanceof HttpError ||
        (e instanceof Error && e.message === 'denied')
      )
        return json({ error: 'forbidden' }, 403)
      if (e instanceof Error && e.message === 'conflict')
        return json({ error: 'conflict' }, 409)
      return json({ error: 'unavailable' }, 503)
    }
  }
  return { orders, relay, advance: host.advance, allocator: host.allocator }
}
