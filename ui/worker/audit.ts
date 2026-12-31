// One audit row per change a person makes in a customer account
// (platform#821). The table is migrations/0003_account_audit.sql. With no
// database bound (tests, or before the D1 binding exists) nothing is
// written: the change itself must not fail because the log is missing.
import type { ConsoleDb } from './db'
import type { RouteContext } from './routes/context'

export async function audit(
  ctx: Pick<RouteContext, 'data' | 'identity'>,
  accountId: string,
  action: string,
  target: string
): Promise<void> {
  if (!ctx.data) return
  await auditIn(
    await ctx.data.forAccount(accountId),
    ctx.identity.uid ?? '',
    accountId,
    action,
    target
  )
}

// The same row, through a database already scoped to the account.
export async function auditIn(
  db: ConsoleDb,
  actor: string,
  accountId: string,
  action: string,
  target: string
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO account_audit (account_id, actor_uid, action, target, at) VALUES (?, ?, ?, ?, ?)'
    )
    .bind(accountId, actor, action, target, Date.now())
    .run()
}
