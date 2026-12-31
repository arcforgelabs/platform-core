import type { Identity } from '../access'
import { HttpError } from '../authz'
import { pgDatabase, type ConsoleData, type Pool } from '../db'
import type { accessShadow } from './access'

type Source = { app: Pool } | { d1: Pick<ConsoleData, 'forAccount'> }
type Target = { computerId: string; gatewayId: string; generation: number }

// Internal only. Use the uncached app pool. The scope lives for this single
// read transaction. No privileged handle or raw rows leave the adapter.
function memberDatabase(app: Pool, account: string, computer: string) {
  return pgDatabase(
    {
      transaction: (run) =>
        app.transaction(async (query) => {
          await query("SELECT set_config('app.member_scope','on',true)", [])
          return run(query)
        }),
    },
    { role: 'app', account, boxes: [computer] }
  )
}

// A computer's immutable ID owns its backup history across gateway upgrades.
// Never return object names, reports, support actions or requester identities.
export async function backupActivity(
  source: Source,
  access: ReturnType<typeof accessShadow>,
  identity: Identity,
  account: string,
  target: Target,
  limit = 20
) {
  const { computerId, gatewayId, generation } = target
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new HttpError(400, 'invalid page size')
  const grant = (await access.visible(identity, account)).find(
    (g) =>
      g.computerId === computerId &&
      g.gatewayId === gatewayId &&
      g.generation === generation &&
      g.capabilities.includes('telemetry')
  )
  if (!grant) throw new HttpError(404, 'not found')
  const db =
    'app' in source
      ? memberDatabase(source.app, account, computerId)
      : await source.d1.forAccount(account)
  const { results } = await db
    .prepare(
      `SELECT kind,state,requested_at,COUNT(*) OVER () AS total FROM backup_requests
  WHERE account_id=? AND box_id=? AND kind IN ('on','off','now','restore','delete','export','import')
  ORDER BY requested_at DESC,id DESC LIMIT ?`
    )
    .bind(account, computerId, limit)
    .all<{ kind: string; state: string; requested_at: number; total: number }>()
  if (!(await access.recheck(identity, grant, 'telemetry')))
    throw new HttpError(404, 'not found')
  return {
    total: results[0]?.total ?? 0,
    items: results.map(({ kind, state, requested_at }) => ({
      kind,
      state,
      requestedAt: requested_at,
    })),
  }
}
