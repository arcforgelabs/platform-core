// Trusted server-side stores. Use only the uncached system pool after authorization.
import { enter, toPostgres, type Pool } from '../db'
import { gatewayRecords } from '../gateways/storage'

export function gatewayTransaction(pool: Pool, accountId: string) {
  return <T>(run: (tx: ReturnType<typeof gatewayRecords>) => Promise<T>) =>
    pool.transaction(async (query) => {
      // Serialization failures propagate. Never replay a provider operation here.
      await query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE', [])
      await enter(query, { role: 'system' })
      return run(
        gatewayRecords(accountId, {
          async read(sql, values) {
            const { rows } = await query(toPostgres(sql), values)
            return rows.length ? { payload: String(rows[0].payload) } : null
          },
          async write(sql, values) {
            await query(toPostgres(sql), values)
          },
        })
      )
    })
}

type Key = readonly [string, string, string]
type Agent = {
  computerId: string
  gatewayId: string
  generation: number
  agentId: string
  upstreamAgentId: string
}
type Stage =
  'queued' | 'claimed' | 'dispatched' | 'applied' | 'cancelled' | 'superseded'
type Row = { payload: string; stage: Stage; receipt: string | null }

// The publication owner verifies canonical payloads, expected revision,
// health, expiry and receipts. Bind the store to one current actor and agent.
// Recheck must resolve *both* IDs on the current generation each time.
export function publicationOperations(
  pool: Pool,
  scope: { accountId: string; actorId: string; agent: Agent },
  recheck: () => Promise<boolean>,
  // Only the service reconciler may supply this after verifying expiry and,
  // for dispatched work, the upstream outcome. Never grants read or dispatch.
  reconcile?: (change: {
    key: Key
    agent: Agent
    payload: string
    prior: Stage
    next: Stage
    receipt?: string
  }) => Promise<boolean>
) {
  const { accountId, actorId, agent } = scope
  const { computerId, gatewayId, generation, agentId, upstreamAgentId } = agent
  const identity = [
    accountId,
    actorId,
    computerId,
    gatewayId,
    generation,
    agentId,
    upstreamAgentId,
  ]
  const where =
    'account_id=$1 AND actor_id=$2 AND computer_id=$3 AND gateway_id=$4 AND generation=$5 AND agent_id=$6 AND upstream_agent_id=$7 AND operation_id=$8'
  async function execute(
    key: Key,
    sql: string,
    extra: unknown[] = [],
    recovery?: () => Promise<boolean>
  ) {
    const operationId = key[2]
    if (
      !identity.every(Boolean) ||
      !upstreamAgentId ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      key[0] !== accountId ||
      key[1] !== actorId ||
      !operationId ||
      (!(await recheck()) && !(await recovery?.()))
    )
      throw new Error('denied')
    return pool.transaction(async (query) => {
      await enter(query, { role: 'system' })
      return query(sql, [...identity, operationId, ...extra])
    })
  }
  return {
    async read(key: Key) {
      const result = await execute(
        key,
        `SELECT payload,stage,receipt FROM customize_operations WHERE ${where}`
      )
      return (result.rows[0] as Row | undefined) ?? null
    },
    async reserve(key: Key, target: Agent, payload: string) {
      if (
        target.computerId !== computerId ||
        target.gatewayId !== gatewayId ||
        target.generation !== generation ||
        target.agentId !== agentId ||
        target.upstreamAgentId !== upstreamAgentId
      )
        throw new Error('denied')
      const result = await execute(
        key,
        `INSERT INTO customize_operations
       (account_id,actor_id,computer_id,gateway_id,generation,agent_id,upstream_agent_id,operation_id,payload,stage)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued') ON CONFLICT DO NOTHING`,
        [payload]
      )
      return result.count === 1
    },
    async compareAndSet(
      key: Key,
      payload: string,
      prior: Stage,
      next: Stage,
      receipt?: string
    ) {
      const operationId = key[2]
      const allowed =
        (prior === 'queued' && (next === 'claimed' || next === 'cancelled')) ||
        (prior === 'claimed' &&
          (next === 'dispatched' || next === 'cancelled')) ||
        (prior === 'dispatched' &&
          (next === 'applied' || next === 'cancelled' || next === 'superseded'))
      if (!allowed || (next === 'applied') !== !!receipt) return false
      const result = await execute(
        key,
        `UPDATE customize_operations SET stage=$11,receipt=$12
       WHERE ${where} AND payload=$9 AND stage=$10`,
        [payload, prior, next, receipt ?? null],
        reconcile &&
          (next === 'cancelled' || next === 'superseded' || next === 'applied')
          ? () =>
              reconcile({
                key: [accountId, actorId, operationId],
                agent: {
                  computerId,
                  gatewayId,
                  generation,
                  agentId,
                  upstreamAgentId,
                },
                payload,
                prior,
                next,
                receipt,
              })
          : undefined
      )
      return result.count === 1
    },
  }
}
