import { ACCOUNT_ID, AccessError, verifyAccess, verifyService } from './access'
import type { ConsoleData, ConsoleDb } from './db'
import type { AccountsDirectory } from './keycloak'
import { verifyLocalProof } from './local-gateway-proof'
import { json } from './routes/context'

export const ENROLLMENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const SELF_HOSTED_REPORT = '/api/self-hosted/report'
const FRESH_MS = 45_000
const REPORT_AGE_MS = 12_000
const SOCKET_LEASE_MS = 25_000

export type SelfHostedEnv = {
  SELF_HOSTED_IDS?: string
  SELF_HOSTED_PILOT?: string
  SELF_HOSTED_PUBLIC_HOST?: string
  SELF_HOSTED_REPORT_AUD?: string
  SELF_HOSTED_REPORT_CLIENT_ID?: string
  SELF_HOSTED_ORIGIN?: Fetcher
  ACCESS_TEAM_DOMAIN: string
}

export type Pilot = {
  account: string
  id: string
  hostname: string
  audience: string
  email: string
  origin: Fetcher
  reportAudience: string
  reportClientId: string
}

// Keep the original, unsuffixed binding and report endpoint for installed hosts.
// Only reviewed deployments can add a private service. Never construct a fetch
// target or look up an arbitrary binding from a request.
export function localRoutes(env: SelfHostedEnv): Pilot[] {
  const legacy = selfHostedPilot(env)
  const routes = legacy ? [legacy] : []
  const bindings = env as unknown as Record<string, unknown>
  for (const id of env.SELF_HOSTED_IDS?.split(',') ?? []) {
    if (!ENROLLMENT_ID.test(id)) return []
    const suffix = '_' + id.replaceAll('-', '')
    const route = selfHostedPilot({
      ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN,
      SELF_HOSTED_PILOT: bindings['SELF_HOSTED_PILOT' + suffix] as string,
      SELF_HOSTED_PUBLIC_HOST: bindings[
        'SELF_HOSTED_PUBLIC_HOST' + suffix
      ] as string,
      SELF_HOSTED_REPORT_AUD: bindings[
        'SELF_HOSTED_REPORT_AUD' + suffix
      ] as string,
      SELF_HOSTED_REPORT_CLIENT_ID: bindings[
        'SELF_HOSTED_REPORT_CLIENT_ID' + suffix
      ] as string,
      SELF_HOSTED_ORIGIN: bindings['SELF_HOSTED_ORIGIN' + suffix] as Fetcher,
    })
    if (!route || route.id !== id || !route.hostname.startsWith(id + '-local.'))
      continue
    if (
      routes.some(
        (other) =>
          other.id === id ||
          other.hostname === route.hostname ||
          other.audience === route.audience ||
          other.reportAudience === route.reportAudience ||
          other.reportClientId === route.reportClientId ||
          other.origin === route.origin
      )
    )
      return []
    routes.push(route)
  }
  return routes
}

function selfHostedPilot(env: SelfHostedEnv): Pilot | undefined {
  if (
    !env.SELF_HOSTED_PILOT ||
    !env.SELF_HOSTED_ORIGIN ||
    !env.SELF_HOSTED_REPORT_AUD ||
    !env.SELF_HOSTED_REPORT_CLIENT_ID
  )
    return
  try {
    const value = JSON.parse(env.SELF_HOSTED_PILOT) as Record<string, unknown>
    const { account, id, hostname, audience, email } = value
    if (
      typeof account !== 'string' ||
      !ACCOUNT_ID.test(account) ||
      typeof id !== 'string' ||
      !ENROLLMENT_ID.test(id) ||
      typeof hostname !== 'string' ||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])$/.test(hostname) ||
      hostname !== env.SELF_HOSTED_PUBLIC_HOST ||
      typeof audience !== 'string' ||
      !audience ||
      typeof email !== 'string' ||
      !/^[^\s@]+@[^\s@]+$/.test(email)
    )
      return
    return {
      account,
      id,
      hostname,
      audience,
      email: email.toLowerCase(),
      origin: env.SELF_HOSTED_ORIGIN,
      reportAudience: env.SELF_HOSTED_REPORT_AUD,
      reportClientId: env.SELF_HOSTED_REPORT_CLIENT_ID,
    }
  } catch {
    return
  }
}

export type RemoteRow = {
  remote_owner: string | null
  remote_revision: number
  remote_changed_at: number | null
  rpc_seen_at: number | null
  tunnel_seen_at: number | null
  remote_seen_at: number | null
}

type ReportRow = RemoteRow & { connector_key: string }

export function remoteReadyFor(row: RemoteRow, now = Date.now()) {
  const { remote_owner, rpc_seen_at, tunnel_seen_at } = row
  if (
    !remote_owner ||
    rpc_seen_at === null ||
    tunnel_seen_at === null ||
    rpc_seen_at > now ||
    tunnel_seen_at > now
  )
    return 0
  return Math.max(0, Math.min(rpc_seen_at, tunnel_seen_at) + FRESH_MS - now)
}

export function pilotRow(db: ConsoleDb, pilot: Pilot) {
  return db
    .prepare(
      `SELECT connector_key, remote_owner, remote_revision, remote_changed_at,
       rpc_seen_at, tunnel_seen_at, remote_seen_at FROM local_gateways
     WHERE account_id = ? AND id = ? AND revoked_at IS NULL`
    )
    .bind(pilot.account, pilot.id)
    .first<ReportRow>()
}

export async function changeRemote(
  db: ConsoleDb,
  pilot: Pilot,
  owner: string | null,
  revision: number
) {
  const result = await db
    .prepare(
      `UPDATE local_gateways SET remote_owner = ?, remote_revision = remote_revision + 1,
       remote_changed_at = ?, rpc_seen_at = NULL, tunnel_seen_at = NULL
     WHERE account_id = ? AND id = ? AND revoked_at IS NULL
       AND remote_revision = ? AND remote_owner IS DISTINCT FROM ?`
    )
    .bind(owner, Date.now(), pilot.account, pilot.id, revision, owner)
    .run()
  if (result.meta.changes) return 'ok'
  const row = await pilotRow(db, pilot)
  if (!row) return 'missing'
  return row.remote_owner === owner &&
    (row.remote_revision === revision || row.remote_revision === revision + 1)
    ? 'ok'
    : 'conflict'
}

function denied(status = 404) {
  return new Response(null, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

async function readReport(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
  let body = ''
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > 1024) {
        void reader.cancel().catch(() => undefined)
        return null
      }
      body += decoder.decode(chunk.value, { stream: true })
    }
    const value = JSON.parse(body + decoder.decode()) as Record<string, unknown>
    if (
      typeof value.at === 'number' &&
      Number.isSafeInteger(value.at) &&
      typeof value.signature === 'string' &&
      value.signature.length === 86
    )
      return { at: value.at, signature: value.signature }
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
  return null
}

// The signed report only speaks for local RPC. The Worker separately fetches
// readiness over the fixed private tunnel binding. Redirects never follow.
export async function reportSelfHosted(
  request: Request,
  env: SelfHostedEnv,
  data: ConsoleData | undefined,
  verify = verifyService
) {
  const path = new URL(request.url).pathname
  const legacy = selfHostedPilot(env)
  const pilot = localRoutes(env).find(
    (route) =>
      path ===
      (route.id === legacy?.id
        ? SELF_HOSTED_REPORT
        : SELF_HOSTED_REPORT + '/' + route.id)
  )
  if (!pilot || !data || request.method !== 'POST') return denied()
  try {
    await verify(request, {
      teamDomain: env.ACCESS_TEAM_DOMAIN,
      audience: pilot.reportAudience,
      clientId: pilot.reportClientId,
    })
  } catch {
    return denied(403)
  }
  const report = await readReport(request)
  const now = Date.now()
  if (!report || report.at <= now - REPORT_AGE_MS || report.at > now)
    return json({ error: 'Invalid or expired Gateway report.' }, 400)
  const db = await data.forAccount(pilot.account)
  const row = await pilotRow(db, pilot)
  if (
    !row?.remote_owner ||
    row.remote_changed_at === null ||
    report.at <= row.remote_changed_at ||
    (row.rpc_seen_at !== null && report.at <= row.rpc_seen_at)
  )
    return denied()
  if (
    !(await verifyLocalProof(row.connector_key, report.signature, [
      'arcforge-local-ready-v1',
      pilot.account,
      pilot.id,
      report.at,
    ]))
  )
    return denied(403)

  let tunnelSeen: number | null = null
  try {
    const reachable = await pilot.origin.fetch('http://127.0.0.1/readyz', {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(3500),
    })
    if (reachable.status === 200) tunnelSeen = Date.now()
    void reachable.body?.cancel().catch(() => undefined)
  } catch {
    // A late, interrupted, or failed probe never refreshes readiness.
  }
  const result = await db
    .prepare(
      `UPDATE local_gateways SET rpc_seen_at = ?, tunnel_seen_at = ?,
       remote_seen_at = COALESCE(?, remote_seen_at)
     WHERE account_id = ? AND id = ? AND revoked_at IS NULL
       AND remote_revision = ? AND remote_owner IS NOT NULL
       AND (rpc_seen_at IS NULL OR rpc_seen_at < ?)`
    )
    .bind(
      report.at,
      tunnelSeen,
      tunnelSeen,
      pilot.account,
      pilot.id,
      row.remote_revision,
      report.at
    )
    .run()
  return result.meta.changes ? denied(204) : denied()
}

function privateRequest(
  request: Request,
  publicHostname: string,
  clientIp: string
) {
  const url = new URL(request.url)
  const origin = new URL(`http://${publicHostname}`)
  origin.pathname = url.pathname
  origin.search = url.search
  const headers = new Headers(request.headers)
  for (const name of [...headers.keys()]) {
    if (
      name === 'host' ||
      name === 'cookie' ||
      name === 'forwarded' ||
      name === 'x-real-ip' ||
      name.startsWith('cf-') ||
      name.startsWith('x-forwarded-')
    )
      headers.delete(name)
  }
  headers.set('x-forwarded-for', clientIp)
  headers.set('x-forwarded-host', publicHostname)
  headers.set('x-forwarded-proto', 'https')
  // A private service binding fixes both the tunnel and the origin port.
  // A redirect from the owner's Gateway must not trigger another subrequest.
  return new Request(origin, {
    method: request.method,
    headers,
    body: request.body,
    redirect: 'manual',
    signal: AbortSignal.timeout(SOCKET_LEASE_MS),
  })
}

// A trusted edge Worker owns both sockets. A fixed bound also covers Access
// revocation, even when the originating Gateway ignores control-plane changes.
// A new upgrade has to go back through Access and the live Platform check.
export function leasedSocket(
  upstream: WebSocket,
  waitUntil: (promise: Promise<void>) => void,
  leaseMs = SOCKET_LEASE_MS
) {
  const [client, edge] = Object.values(new WebSocketPair())
  edge.binaryType = 'arraybuffer'
  upstream.binaryType = 'arraybuffer'
  edge.accept()
  upstream.accept()
  const deadline = Date.now() + leaseMs
  const expiry = new Promise<void>((done) => {
    let closed = false
    const timer = setTimeout(close, leaseMs)
    function close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      for (const socket of [edge, upstream]) {
        try {
          socket.close(1001, 'Reconnect through Platform')
        } catch {
          // The peer may have already closed.
        }
      }
      done()
    }
    for (const [source, destination] of [
      [edge, upstream],
      [upstream, edge],
    ]) {
      source.addEventListener('message', ({ data }) => {
        if (closed || Date.now() >= deadline) return close()
        try {
          destination.send(data)
        } catch {
          close()
        }
      })
      source.addEventListener('close', close, { once: true })
      source.addEventListener('error', close, { once: true })
    }
  })
  waitUntil(expiry)
  return client
}

export async function openSelfHostedBrowser(
  request: Request,
  env: SelfHostedEnv,
  data: ConsoleData | undefined,
  dir: AccountsDirectory | null,
  ctx?: ExecutionContext,
  verify = verifyAccess
) {
  const began = Date.now()
  const url = new URL(request.url)
  const pilot = localRoutes(env).find(
    (route) => route.hostname === url.hostname
  )
  if (
    !pilot ||
    !data ||
    !dir ||
    url.hostname !== pilot.hostname ||
    url.protocol !== 'https:'
  )
    return denied()
  const access = await verify(request, {
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    audience: pilot.audience,
  }).catch((error: unknown) => {
    if (error instanceof AccessError) return null
    throw error
  })
  if (!access?.uid || access.email !== pilot.email) return denied(403)
  const row = await pilotRow(await data.forAccount(pilot.account), pilot)
  if (
    row?.remote_owner !== access.uid ||
    !remoteReadyFor(row) ||
    (await dir.roleOf(pilot.account, access.uid)) !== 'owner'
  )
    return denied(403)

  const upgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket'
  const origin = request.headers.get('origin')
  const requiresOrigin = upgrade || !['GET', 'HEAD'].includes(request.method)
  if ((origin !== null || requiresOrigin) && origin !== url.origin)
    return denied(403)
  if (upgrade && (!ctx || request.method !== 'GET')) return denied(503)
  const clientIp = request.headers.get('cf-connecting-ip')
  if (!clientIp || !/^[a-f0-9:.]{3,45}$/i.test(clientIp)) return denied(403)
  let upstream: Response
  try {
    upstream = await pilot.origin.fetch(
      privateRequest(request, pilot.hostname, clientIp)
    )
  } catch {
    return denied(502)
  }
  const headers = new Headers(upstream.headers)
  for (const name of [...headers.keys()]) {
    if (name.startsWith('access-control-')) headers.delete(name)
  }
  headers.delete('set-cookie')
  headers.delete('clear-site-data')
  headers.set('cross-origin-opener-policy', 'same-origin')
  headers.set('origin-agent-cluster', '?1')
  headers.set('cache-control', 'no-store')
  headers.set('referrer-policy', 'no-referrer')
  if (upgrade) {
    const remaining = SOCKET_LEASE_MS - (Date.now() - began)
    if (
      upstream.status !== 101 ||
      !upstream.webSocket ||
      !ctx ||
      remaining <= 0
    ) {
      if (upstream.webSocket) {
        upstream.webSocket.accept()
        upstream.webSocket.close(1001, 'Reconnect through Platform')
      }
      void upstream.body?.cancel().catch(() => undefined)
      return denied(502)
    }
    headers.delete('sec-websocket-accept')
    const webSocket = leasedSocket(
      upstream.webSocket,
      ctx.waitUntil.bind(ctx),
      remaining
    )
    return new Response(null, { status: 101, webSocket, headers })
  }
  return new Response(upstream.body, { status: upstream.status, headers })
}
