import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { Identity } from './access'
import { d1Data } from './db'
import { handleApi, type Env } from './index'
import type { AccountsDirectory } from './keycloak'
import {
  leasedSocket,
  openSelfHostedBrowser,
  reportSelfHosted,
} from './self-hosted'

const account = 'cabcde'
const id = 'd4dcd7ca-3b9a-469b-a280-791ab85e9c3b'
const hostname = 'gateway.example.test'
const consoleOrigin = 'https://platform.example.test'
const base = `${consoleOrigin}/api/accounts/${account}/local-gateways`
const owner: Identity = {
  uid: 'owner',
  email: 'owner@example.test',
  name: 'Owner',
  orgs: [],
}
const member: Identity = { ...owner, uid: 'member' }
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const roleOf = vi.fn(async (requestedAccount: string, uid: string) =>
  requestedAccount === account ? (uid === 'owner' ? 'owner' : 'member') : null
)
const dir = { roleOf } as unknown as AccountsDirectory
const origin = vi.fn()
const secondId = 'e4dcd7ca-3b9a-469b-a280-791ab85e9c3b'
const secondHost = secondId + '-local.example.test'
const suffix = '_' + secondId.replaceAll('-', '')
const secondOrigin = vi.fn()
const flags = {
  SELF_HOSTED_IDS: secondId,
  ['SELF_HOSTED_PUBLIC_HOST' + suffix]: secondHost,
  ['SELF_HOSTED_PILOT' + suffix]: JSON.stringify({
    account,
    id: secondId,
    hostname: secondHost,
    audience: 'second-browser',
    email: owner.email,
  }),
  ['SELF_HOSTED_REPORT_AUD' + suffix]: 'second-report',
  ['SELF_HOSTED_REPORT_CLIENT_ID' + suffix]: 'second-client',
  ['SELF_HOSTED_ORIGIN' + suffix]: { fetch: secondOrigin },
  SELF_HOSTED_PUBLIC_HOST: hostname,
  SELF_HOSTED_PILOT: JSON.stringify({
    account,
    id,
    hostname,
    audience: 'browser-aud',
    email: owner.email,
  }),
  SELF_HOSTED_REPORT_AUD: 'report-aud',
  SELF_HOSTED_REPORT_CLIENT_ID: 'report-client',
  SELF_HOSTED_ORIGIN: { fetch: origin } as unknown as Fetcher,
  ACCESS_TEAM_DOMAIN: 'https://test.cloudflareaccess.com',
}
let mf: Miniflare
let db: D1Database

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch() {return new Response()}}',
      d1Databases: { DB: 'self-hosted' },
    })
  )
  db = (await mf.getD1Database('DB')) as unknown as D1Database
  for (const migration of [
    '0015_local_gateways.sql',
    '0028_local_gateway_remote.sql',
  ]) {
    const sql = readFileSync(`worker/migrations/${migration}`, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    await db.batch(
      sql
        .split(';')
        .filter((line) => line.trim())
        .map((line) => db.prepare(line))
    )
  }
  await db.batch([
    db
      .prepare(
        'INSERT INTO local_gateway_pairings (id, account_id, owner_id, expires_at) VALUES (?, ?, ?, 1)'
      )
      .bind(id, account, owner.uid),
    db
      .prepare(
        'INSERT INTO local_gateways (id, account_id, name, connector_key, paired_at) VALUES (?, ?, ?, ?, 1)'
      )
      .bind(id, account, 'Local pilot', publicKey.export({ format: 'jwk' }).x),
  ])
})
afterAll(async () => {
  await mf?.dispose()
})

const call = (action = '', method = 'GET', identity = owner, body?: unknown) =>
  handleApi(
    new Request(base + action, {
      method,
      headers: { origin: consoleOrigin, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { ...flags, CONSOLE_ORIGIN: consoleOrigin, CHECKOUT_DB: db } as Env,
    {
      directory: dir,
      verify: async () => ({ ...identity }),
    }
  )

function reportRequest(at: number, key = privateKey, enrollment = id) {
  return new Request(
    consoleOrigin +
      '/api/self-hosted/report' +
      (enrollment === id ? '' : '/' + enrollment),
    {
      method: 'POST',
      body: JSON.stringify({
        at,
        signature: sign(
          null,
          Buffer.from(
            JSON.stringify(['arcforge-local-ready-v1', account, enrollment, at])
          ),
          key
        ).toString('base64url'),
      }),
    }
  )
}

const browser = (identity = owner, requestOrigin?: string, host = hostname) =>
  openSelfHostedBrowser(
    new Request(`https://${host}/dashboard`, {
      headers: {
        cookie: 'CF_Authorization=private',
        'cf-connecting-ip': '192.0.2.20',
        'x-real-ip': '127.0.0.1',
        'x-forwarded-for': '127.0.0.1',
        ...(requestOrigin ? { origin: requestOrigin } : {}),
      },
    }),
    flags,
    d1Data(db),
    dir,
    undefined,
    async () => identity
  )

async function listedGateways() {
  return (await (await call()).json()) as Array<{ remote: { status: string } }>
}

it('requires an assigned live Owner and independent, fresh readiness before browser Open', async () => {
  const connectorPublicKey = publicKey.export({ format: 'jwk' }).x
  expect(
    ((await (await call()).json()) as Record<string, unknown>[])[0]
  ).toMatchObject({ id, connectorPublicKey })
  expect(
    (
      (await (await call('', 'GET', member)).json()) as Record<
        string,
        unknown
      >[]
    )[0]
  ).not.toHaveProperty('connectorPublicKey')
  const at = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(at)
  try {
    expect(
      (
        await call(`/${id}/remote`, 'PUT', member, {
          enabled: true,
          revision: 0,
        })
      ).status
    ).toBe(403)
    expect(
      (
        await call(`/${id}/remote`, 'PUT', owner, {
          enabled: true,
          revision: 0,
        })
      ).status
    ).toBe(200)
    expect((await call(`/${id}/open`)).status).toBe(409)
    const verify = vi.fn()
    const report = (input: Request) =>
      reportSelfHosted(input, flags, d1Data(db), verify)
    clock.mockReturnValue(at + 1000)
    expect(
      (
        await report(
          reportRequest(at + 1000, generateKeyPairSync('ed25519').privateKey)
        )
      ).status
    ).toBe(403)
    expect(origin).not.toHaveBeenCalled()
    origin.mockResolvedValueOnce(new Response(null, { status: 503 }))
    expect((await report(reportRequest(at + 1000))).status).toBe(204)
    expect((await call(`/${id}/open`)).status).toBe(409)
    expect((await report(reportRequest(at + 1000))).status).toBe(404)
    clock.mockReturnValue(at + 2000)
    origin.mockResolvedValueOnce(new Response(null, { status: 200 }))
    expect((await report(reportRequest(at + 2000))).status).toBe(204)
    expect(verify).toHaveBeenCalledWith(
      expect.any(Request),
      expect.objectContaining({
        audience: 'report-aud',
        clientId: 'report-client',
      })
    )
    expect(origin).toHaveBeenCalledWith(
      'http://127.0.0.1/readyz',
      expect.objectContaining({ redirect: 'manual' })
    )
    expect((await call(`/${id}/open`)).headers.get('location')).toBe(
      `https://${hostname}/`
    )
    expect(
      (
        await call(`/${id}/remote`, 'PUT', owner, {
          enabled: true,
          revision: 0,
        })
      ).status
    ).toBe(200)
    expect((await call(`/${id}/open`)).status).toBe(302)
    expect((await call(`/${id}/open`, 'GET', member)).status).toBe(403)
    expect((await browser(member)).status).toBe(403)
    expect((await browser(owner, 'https://other.example.test')).status).toBe(
      403
    )
    origin.mockImplementationOnce(async (upstream: Request) => {
      expect(upstream.url).toBe(`http://${hostname}/dashboard`)
      expect(upstream.headers.has('cookie')).toBe(false)
      expect(upstream.headers.has('x-real-ip')).toBe(false)
      expect(upstream.headers.get('x-forwarded-for')).toBe('192.0.2.20')
      expect(upstream.headers.get('x-forwarded-proto')).toBe('https')
      return new Response('Gateway UI', {
        headers: {
          'Set-Cookie': 'CF_Authorization=upstream',
          'Clear-Site-Data': '"cookies"',
          'Access-Control-Allow-Credentials': 'true',
        },
      })
    })
    const page = await browser()
    expect(page.headers.has('set-cookie')).toBe(false)
    expect(page.headers.has('clear-site-data')).toBe(false)
    expect(page.headers.has('access-control-allow-credentials')).toBe(false)
    expect(page.headers.get('cross-origin-opener-policy')).toBe('same-origin')
    expect(await page.text()).toBe('Gateway UI')
    // A sibling on the same account has a separate connector, Access
    // application and private service, even when the Owner is identical.
    const keys = generateKeyPairSync('ed25519')
    await db.batch([
      db
        .prepare(
          'INSERT INTO local_gateway_pairings (id, account_id, owner_id, expires_at) VALUES (?, ?, ?, 1)'
        )
        .bind(secondId, account, owner.uid),
      db
        .prepare(
          'INSERT INTO local_gateways (id, account_id, name, connector_key, paired_at) VALUES (?, ?, ?, ?, 0)'
        )
        .bind(
          secondId,
          account,
          'Sibling',
          keys.publicKey.export({ format: 'jwk' }).x
        ),
    ])
    expect(
      (
        await call('/' + secondId + '/remote', 'PUT', owner, {
          enabled: true,
          revision: 0,
        })
      ).status
    ).toBe(200)
    clock.mockReturnValue(at + 3000)
    expect(
      (await report(reportRequest(at + 3000, privateKey, secondId))).status
    ).toBe(403)
    expect(secondOrigin).not.toHaveBeenCalled()
    expect((await call('/' + secondId + '/open')).status).toBe(409)
    clock.mockReturnValue(at + 48_000)
    expect((await call(`/${id}/open`)).status).toBe(409)
    expect((await listedGateways())[0].remote).toMatchObject({
      status: 'unavailable',
      lastSeen: at + 2000,
      canOpen: false,
    })
    expect((await browser()).status).toBe(403)
    clock.mockReturnValue(at + 48_500)
    origin.mockResolvedValueOnce(new Response())
    expect((await report(reportRequest(at + 48_500))).status).toBe(204)
    expect((await call('/' + id + '/open')).status).toBe(302)
    secondOrigin.mockResolvedValueOnce(new Response())
    expect(
      (await report(reportRequest(at + 48_500, keys.privateKey, secondId)))
        .status
    ).toBe(204)
    expect(verify).toHaveBeenLastCalledWith(
      expect.any(Request),
      expect.objectContaining({
        audience: 'second-report',
        clientId: 'second-client',
      })
    )
    clock.mockReturnValue(at + 49_000)
    origin.mockImplementationOnce(async () => {
      expect(
        (
          await call(`/${id}/remote`, 'PUT', owner, {
            enabled: false,
            revision: 1,
          })
        ).status
      ).toBe(200)
      return new Response()
    })
    expect((await report(reportRequest(at + 49_000))).status).toBe(404)
    expect(
      (
        await call(`/${id}/remote`, 'PUT', owner, {
          enabled: true,
          revision: 1,
        })
      ).status
    ).toBe(409)
    expect((await listedGateways())[0].remote.status).toBe('paused')
    expect((await browser()).status).toBe(403)
    expect((await call(`/${id}`, 'DELETE')).status).toBe(200)
    expect((await browser()).status).toBe(403)
    expect((await call('/' + secondId + '/open')).headers.get('location')).toBe(
      'https://' + secondHost + '/'
    )
    secondOrigin.mockResolvedValueOnce(new Response('Sibling UI'))
    expect(await (await browser(owner, undefined, secondHost)).text()).toBe(
      'Sibling UI'
    )
    expect((await browser(member, undefined, secondHost)).status).toBe(403)
    expect((await call('/' + secondId, 'DELETE')).status).toBe(200)
    expect(await (await call()).json()).toEqual([])
  } finally {
    clock.mockRestore()
  }
})

it('closes both ends of a browser socket when its edge lease expires', () => {
  class Socket extends EventTarget {
    accept = vi.fn()
    close = vi.fn()
    send = vi.fn()
  }
  const client = new Socket()
  const edge = new Socket()
  const originSocket = new Socket()
  const keepAlive = vi.fn()
  vi.useFakeTimers()
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0 = client
      1 = edge
    }
  )
  try {
    expect(
      leasedSocket(originSocket as unknown as WebSocket, keepAlive, 25)
    ).toBe(client)
    edge.dispatchEvent(new MessageEvent('message', { data: 'hello' }))
    originSocket.dispatchEvent(new MessageEvent('message', { data: 'world' }))
    expect(originSocket.send).toHaveBeenCalledWith('hello')
    expect(edge.send).toHaveBeenCalledWith('world')
    vi.advanceTimersByTime(25)
    expect(edge.close).toHaveBeenCalledOnce()
    expect(originSocket.close).toHaveBeenCalledOnce()
    originSocket.dispatchEvent(
      new MessageEvent('message', { data: 'after expiry' })
    )
    expect(edge.send).toHaveBeenCalledTimes(1)
    expect(keepAlive).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
