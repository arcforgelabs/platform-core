import type { BoxStatusEnv } from '../box-status'
import type { decideConnectorHealth } from '../connector/health-decision'
import type { ConsoleDb } from '../db'
import { recordSignal } from './store'

type Input = Parameters<typeof decideConnectorHealth>[0]
type Sample = Input['evidence'][number]
type Inventory = {
  accountId: string
  target: Extract<Sample['target'], { scope: 'gateway' }>
  validFrom: number
  verifiedUntil: number
  configurationAt: number
  // Accepted signed report times for this exact generation, never poll times.
  reports: readonly number[]
}

type Series = {
  metric: { box: string; host: string; __name__: string }
  values: [number, string][]
}
function pair(points: Series[], name: string, host: Inventory, now: number) {
  const rows = points.filter((p) => p.metric.__name__ === name)
  if (
    rows.length !== 1 ||
    rows[0].metric.host !== 'prod-gw-' + host.target.computerId + '-01'
  )
    return []
  return rows[0].values
    .slice(-2)
    .map(([t, v]) => ({ at: Math.round(t * 1000), value: v }))
    .filter(
      (p) =>
        Number.isSafeInteger(p.at) &&
        p.at >= host.validFrom &&
        p.at <= now &&
        p.at > now - 180000
    )
}

export function correlate(
  host: Inventory,
  series: Series[],
  now: number
): Sample | null {
  if (!(host.verifiedUntil > now)) return null
  const rows = series.filter((s) => s.metric.box === host.target.computerId)
  const probes = pair(rows, 'probe_success', host, now)
  const up = pair(rows, 'up', host, now)
  const last = probes.at(-1)
  if (!last) return null
  const confirmed =
    probes.length === 2 &&
    probes[0].at < last.at &&
    last.at - probes[0].at <= 90000 &&
    up.length === 2 &&
    up[0].at < up[1].at &&
    up.every(
      (p, i) => p.value === '1' && Math.abs(p.at - probes[i].at) <= 30000
    )
  const reports = new Set(
    host.reports.filter(
      (at) =>
        Number.isSafeInteger(at) &&
        at >= host.validFrom &&
        at > now - 180000 &&
        at <= now
    )
  )
  const offline =
    confirmed && probes.every((p) => p.value === '0') && reports.size > 0
  const ready =
    confirmed &&
    probes.every((p) => p.value === '1') &&
    reports.size >= 2 &&
    host.configurationAt >= probes[0].at &&
    host.configurationAt <= now
  const state = offline ? 'offline' : ready ? 'connected' : 'unknown'
  return {
    version: 1,
    accountId: host.accountId,
    target: host.target,
    source: 'probe',
    sequence: last.at,
    observedAt: last.at,
    expiresAt: Math.min(last.at + 180000, host.verifiedUntil),
    state,
    allowedActions: [],
    reason: 'probe_' + state,
    healthRevision: 'probe-' + last.at,
    incidentId: null,
  }
}

// Read-only shadow polling. One bounded instant query returning raw range
// samples, preserving sample timestamps. Absence never resolves an incident.
export async function pollAlloy(
  env: BoxStatusEnv,
  db: ConsoleDb,
  inventory: Inventory[],
  now: number,
  fetcher: typeof fetch = fetch
) {
  const ids = inventory.map((h) => h.target.computerId)
  if (
    !env.BOX_STATUS_READ ||
    !ids.length ||
    ids.length > 50 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !/^[bc][0-9a-hjkmnp-tv-z]{5}$/.test(id))
  )
    return { status: 'unavailable' } as const
  let rows: Series[]
  try {
    const { url, user, token } = JSON.parse(env.BOX_STATUS_READ)
    if (
      typeof url !== 'string' ||
      !/^https:\/\/[a-z0-9.-]+\/api\/prom$/.test(url) ||
      !user ||
      !token
    )
      throw Error()
    const query =
      '{__name__=~"up|probe_success",collector="alloy-status",box=~"' +
      ids.join('|') +
      '"}[3m]'
    const res = await fetcher(
      url + '/api/v1/query?' + new URLSearchParams({ query }),
      {
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
        headers: { authorization: 'Basic ' + btoa(user + ':' + token) },
      }
    )
    if (!res.ok) throw Error()
    const body = (await res.json()) as {
      status: string
      data: { result: Series[] }
    }
    rows = body.data.result
    if (body.status !== 'success' || !Array.isArray(rows) || rows.length > 100)
      throw Error()
  } catch {
    return { status: 'unavailable' } as const
  }
  let accepted = 0
  for (const host of inventory) {
    const sample = correlate(host, rows, now)
    if (sample && (await recordSignal(db, sample, now))) accepted++
  }
  return { status: 'shadow', accepted } as const
}
