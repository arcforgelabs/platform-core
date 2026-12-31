// Which console database a request uses (#1909). D1 today. When both
// Hyperdrive bindings exist (tofu/console, step 3 of
// docs/plans/planetscale-postgres.md), PlanetScale Postgres with row-level
// security instead: CONSOLE_PG logs in as console_app_login_<slot>,
// CONSOLE_PG_SYSTEM as console_system_login_<slot>. This is the only file that
// reads those bindings or CHECKOUT_DB; everything else asks it for
// system() or forAccount().
import { parseClaws } from './claws'
import {
  d1Data,
  frozenData,
  pgData,
  type ConsoleData,
  type ConsoleDb,
} from './db'
import type { BackupEnv } from './pg/backup'
import { hyperdriveAdmin, hyperdrivePool } from './pg/hyperdrive'
import type { AdminPool, Passwords } from './pg/setup'

export type DataEnv = {
  DEV_CREDIT_DB?: D1Database
  DEV_CREDIT_SETTINGS?: string
  PAYG_TEST_DB?: D1Database
  CHECKOUT_DB?: D1Database
  CONSOLE_PG?: Hyperdrive
  CONSOLE_PG_SYSTEM?: Hyperdrive
  CLAWS?: KVNamespace
  // Only while tofu/console has console_pg_setup on (pg/setup.ts).
  CONSOLE_PG_ADMIN?: Hyperdrive
  PG_APP_A_PASSWORD?: string
  PG_APP_B_PASSWORD?: string
  PG_SYSTEM_A_PASSWORD?: string
  PG_SYSTEM_B_PASSWORD?: string
  // "true" during the cutover's write freeze (tofu/console
  // console_write_freeze): reads only, on D1 or Postgres.
  CONSOLE_WRITE_FREEZE?: string
  // The nightly copy (pg/backup.ts): tofu/console console_pg_backups.
  PG_BACKUPS?: R2Bucket
  PG_BACKUP_KEY?: string
}

// One per request: the box list is read once for it.
export function devCreditData(env: DataEnv) {
  if (
    !env.DEV_CREDIT_DB ||
    env.DEV_CREDIT_DB === env.CHECKOUT_DB ||
    env.PAYG_TEST_DB ||
    env.CONSOLE_WRITE_FREEZE === 'true'
  )
    return
  return d1Data(env.DEV_CREDIT_DB).system()
}

export function trialData(env: DataEnv) {
  if (
    !env.PAYG_TEST_DB ||
    env.PAYG_TEST_DB === env.CHECKOUT_DB ||
    env.CONSOLE_WRITE_FREEZE === 'true'
  )
    return
  return d1Data(env.PAYG_TEST_DB)
}

export function consoleData(env: DataEnv): ConsoleData | undefined {
  const data = chosen(env)
  return data && env.CONSOLE_WRITE_FREEZE === 'true' ? frozenData(data) : data
}

function chosen(env: DataEnv): ConsoleData | undefined {
  if (env.CONSOLE_PG && env.CONSOLE_PG_SYSTEM) {
    const claws = env.CLAWS
    let list: Promise<ReturnType<typeof parseClaws>> | undefined
    const pools = {
      app: hyperdrivePool(env.CONSOLE_PG.connectionString),
      system: hyperdrivePool(env.CONSOLE_PG_SYSTEM.connectionString),
    }
    return pgData(pools, async (account) => {
      if (!claws) return []
      list ??= claws.get('claws').then(parseClaws)
      return (await list)
        .filter((r) => r.account === account)
        .map((r) => r.name)
    })
  }
  return env.CHECKOUT_DB ? d1Data(env.CHECKOUT_DB) : undefined
}

// The set-up and copy routes (pg/setup.ts): the admin pool, D1 as the copy
// source, and whether the Worker already uses Postgres.
export function pgSetupData(env: DataEnv):
  | {
      admin: AdminPool
      d1?: ConsoleDb
      passwords: Passwords
      onPostgres: boolean
      frozen: boolean
    }
  | undefined {
  if (!env.CONSOLE_PG_ADMIN) return undefined
  return {
    admin: hyperdriveAdmin(env.CONSOLE_PG_ADMIN.connectionString),
    d1: env.CHECKOUT_DB ? d1Data(env.CHECKOUT_DB).system() : undefined,
    passwords: {
      app_a: env.PG_APP_A_PASSWORD ?? '',
      app_b: env.PG_APP_B_PASSWORD ?? '',
      system_a: env.PG_SYSTEM_A_PASSWORD ?? '',
      system_b: env.PG_SYSTEM_B_PASSWORD ?? '',
    },
    onPostgres: Boolean(env.CONSOLE_PG && env.CONSOLE_PG_SYSTEM),
    frozen: env.CONSOLE_WRITE_FREEZE === 'true',
  }
}

// The nightly copy reads Postgres as the system scope (pg/backup.ts). Only
// when the Worker is on Postgres and the bucket and key are bound.
export function pgBackupData(env: DataEnv): BackupEnv | undefined {
  if (!(env.CONSOLE_PG_SYSTEM && env.CONSOLE_PG && env.PG_BACKUPS)) return
  if (!env.PG_BACKUP_KEY) return
  return {
    system: hyperdrivePool(env.CONSOLE_PG_SYSTEM.connectionString),
    bucket: env.PG_BACKUPS,
    key: env.PG_BACKUP_KEY,
  }
}
