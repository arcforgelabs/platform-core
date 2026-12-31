// The production path, postgres.js on a real Postgres server (review M2):
// set-up through hyperdriveAdmin, then the two scopes through
// hyperdrivePool, as the Worker runs them behind Hyperdrive. It runs where
// CONSOLE_PG_TEST_URL names a disposable server's superuser: CI's checks-ui
// starts one (.github/workflows/ci.yml). PGlite covers the SQL everywhere
// else; this covers the driver, the protocol and SCRAM.
import { createConnection, createServer, type AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { pgDatabase } from '../db'
import { dump, restore } from './backup'
import { hyperdriveAdmin, hyperdrivePool } from './hyperdrive'
import { LOGINS, setup, type Passwords } from './setup'

const url = process.env.CONSOLE_PG_TEST_URL

// CI always has the server: a CI run without it must fail, not skip green.
it('has its Postgres in CI', () => {
  if (process.env.CI) expect(url, 'CONSOLE_PG_TEST_URL in CI').toBeTruthy()
})

describe.skipIf(!url)('postgres.js on a real server', () => {
  const passwords = Object.fromEntries(
    LOGINS.map((l, i) => [l, String(i).repeat(40)])
  ) as Passwords
  const as = (login: string, password: string) => {
    const u = new URL(url!)
    u.username = login
    u.password = password
    return u.toString()
  }

  it('sets up, logs in with SCRAM and keeps accounts apart', async () => {
    const answer = await setup(hyperdriveAdmin(url!), passwords)
    expect(answer).toMatchObject({ roles: 'ok', passwords: 'set' })
    // A superuser owns this database and its public schema.
    expect(answer.open).toEqual({ public_create: false, temp: false })

    const system = pgDatabase(
      hyperdrivePool(as('console_system_login_b', passwords.system_b)),
      { role: 'system' }
    )
    const run = `r${Date.now()}`
    await system
      .prepare(
        'INSERT INTO account_audit (account_id, actor_uid, action, target, at) VALUES (?, ?, ?, ?, ?)'
      )
      .bind('cother', 'u', run, 't', Date.now())
      .run()
    const app = pgDatabase(
      hyperdrivePool(as('console_app_login_a', passwords.app_a)),
      { role: 'app', account: 'cmine0', boxes: [] }
    )
    expect(
      await app
        .prepare('SELECT count(*) AS n FROM account_audit WHERE action = ?')
        .bind(run)
        .first('n')
    ).toBe(0)
    expect(
      await system
        .prepare('SELECT count(*) AS n FROM account_audit WHERE action = ?')
        .bind(run)
        .first('n')
    ).toBe(1)
    expect(await app.prepare('SHOW statement_timeout').first()).toEqual({
      statement_timeout: '10s',
    })
  }, 60000)

  it('refuses a wrong password and a closed port, quickly', async () => {
    const wrong = hyperdrivePool(as('console_app_login_a', 'x'.repeat(40)))
    await expect(wrong.transaction((q) => q('SELECT 1', []))).rejects.toThrow(
      /password/
    )
    const closed = new URL(url!)
    closed.port = '1'
    const started = Date.now()
    await expect(
      hyperdrivePool(closed.toString()).transaction((q) => q('SELECT 1', []))
    ).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    expect(Date.now() - started).toBeLessThan(5000)
  }, 30000)

  it('tries once more when the connection drops before the transaction', async () => {
    // A proxy that drops the first connection, as a pooled connection that
    // died in a failover, and passes the next ones to the server.
    const target = new URL(url!)
    let seen = 0
    const proxy = createServer((socket) => {
      if (seen++ === 0) return socket.destroy()
      const up = createConnection(Number(target.port), target.hostname)
      socket.pipe(up).pipe(socket)
      up.on('error', () => socket.destroy())
      socket.on('error', () => up.destroy())
    })
    await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok))
    try {
      const via = new URL(as('console_system_login_a', passwords.system_a))
      via.port = String((proxy.address() as AddressInfo).port)
      const pool = hyperdrivePool(via.toString())
      expect(
        await pool.transaction(
          async (q) => (await q('SELECT 1 AS one', [])).rows
        )
      ).toEqual([{ one: 1 }])
      expect(seen).toBe(2)
    } finally {
      proxy.close()
    }
  }, 30000)

  it('never sends a statement twice when it fails', async () => {
    const system = pgDatabase(
      hyperdrivePool(as('console_system_login_a', passwords.system_a)),
      { role: 'system' }
    )
    const run = `f${Date.now()}`
    await expect(
      system.batch([
        system
          .prepare(
            'INSERT INTO account_audit (account_id, actor_uid, action, target, at) VALUES (?, ?, ?, ?, ?)'
          )
          .bind('cother', 'u', run, 't', 1),
        system.prepare('SELECT 1 / 0'),
      ])
    ).rejects.toThrow(/division by zero/)
    expect(
      await system
        .prepare('SELECT count(*) AS n FROM account_audit WHERE action = ?')
        .bind(run)
        .first('n')
    ).toBe(0)
  }, 30000)

  it('takes the nightly copy and tests its restore', async () => {
    const system = hyperdrivePool(
      as('console_system_login_b', passwords.system_b)
    )
    const dumped = await dump(system)
    expect(dumped.tables.length).toBeGreaterThan(10)
    const r = await restore({ system }, 'test', dumped, {
      write: false,
    })
    expect(r).toMatchObject({ written: false, match: true })
  }, 60000)
})
