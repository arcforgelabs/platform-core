// The cutover's write freeze (db.ts readsOnly, data.ts CONSOLE_WRITE_FREEZE):
// reads still answer, a write answers 503 with Retry-After, and nothing
// reaches the database.
import { expect, it } from 'vitest'
import { consoleData } from './data'
import { WritesPaused } from './db'
import worker, { handleApi, type Env } from './index'
import type { AccountsDirectory } from './keycloak'

const ORIGIN = 'https://platform.example'
const OWNER = '11111111-1111-4111-8111-111111111111'

function fakeD1(sent: string[]) {
  return {
    prepare: (sql: string) => {
      sent.push(sql)
      const s = {
        bind: () => s,
        all: async () => ({ results: [], success: true, meta: { changes: 0 } }),
        run: async () => ({ success: true, meta: { changes: 1 } }),
        first: async () => null,
      }
      return s
    },
    batch: async () => [],
  } as unknown as D1Database
}

it('refuses writes before they reach the database, and keeps reads', async () => {
  const sent: string[] = []
  const data = consoleData({
    CHECKOUT_DB: fakeD1(sent),
    CONSOLE_WRITE_FREEZE: 'true',
  })!
  await data.system().prepare('SELECT 1').all()
  expect(() => data.system().prepare('DELETE FROM t')).toThrow(WritesPaused)
  await expect(
    data
      .forAccount('cabcde')
      .then((db) => db.prepare('INSERT INTO t VALUES (1)'))
  ).rejects.toBeInstanceOf(WritesPaused)
  expect(sent).toEqual(['SELECT 1'])
})

it('answers a write route 503 with Retry-After during the freeze', async () => {
  const sent: string[] = []
  const text = JSON.stringify({ name: 'New name' })
  const res = await handleApi(
    new Request(`${ORIGIN}/api/accounts/c7k2mq/name`, {
      method: 'PUT',
      body: text,
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'content-length': String(text.length),
      },
    }),
    {
      ASSETS: {} as Fetcher,
      CLAWS: { get: async () => '[]' } as unknown as KVNamespace,
      ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
      ACCESS_AUD: 'aud',
      CONSOLE_ORIGIN: ORIGIN,
      CHECKOUT_DB: fakeD1(sent),
      CONSOLE_WRITE_FREEZE: 'true',
    } as unknown as Env,
    {
      verify: async () => ({
        email: 'x@example.test',
        name: 'x',
        uid: OWNER,
        orgs: ['c7k2mq'],
      }),
      directory: {
        roleOf: async () => 'owner',
        inGroup: async () => false,
        accountsOf: async () => [{ id: 'c7k2mq', name: 'Eve', role: 'owner' }],
        renameAccount: async () => {},
      } as unknown as AccountsDirectory,
    }
  )
  expect(res.status).toBe(503)
  expect(res.headers.get('retry-after')).toBe('300')
  expect(await res.json()).toMatchObject({ reason: 'paused' })
  expect(sent.filter((s) => !/^\s*SELECT/i.test(s))).toEqual([])
})

it('refuses every write request at the door, before any outside effect', async () => {
  const sent: string[] = []
  const env = {
    ASSETS: { fetch: async () => new Response('page') } as unknown as Fetcher,
    CHECKOUT_DB: fakeD1(sent),
    CONSOLE_WRITE_FREEZE: 'true',
  } as unknown as Env
  for (const [method, path] of [
    ['PUT', '/api/accounts/c7k2mq/name'],
    ['POST', '/webhooks/stripe'],
    ['POST', '/api/connector/tickets'],
    ['POST', '/api/runner/orders/o1/progress'],
  ]) {
    const res = await worker.fetch(
      new Request(`${ORIGIN}${path}`, { method, body: '{}' }),
      env
    )
    expect({ path, status: res.status }).toEqual({ path, status: 503 })
    expect(res.headers.get('retry-after')).toBe('300')
  }
  // The cutover's own runner calls and every read still pass the door.
  for (const [method, path] of [
    ['POST', '/api/runner/pg/copy'],
    ['POST', '/api/runner/pg/restore'],
    ['POST', '/api/runner/halt/clear'],
    ['POST', '/api/errors'],
    ['GET', '/agents'],
  ]) {
    const res = await worker.fetch(
      new Request(`${ORIGIN}${path}`, { method }),
      env
    )
    expect({ path, status: res.status }).not.toEqual({ path, status: 503 })
  }
  expect(sent).toEqual([])
})
