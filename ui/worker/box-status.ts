// The online light for each box (docs/handover/box-telemetry.md). Every
// managed box (unless box_status: false) runs Alloy with status.alloy, which
// sends two series to our Grafana stack each minute: up (Alloy reports) and probe_success
// (the Gateway answers /healthz), both with collector="alloy-status" and the
// box id as label box. BOX_STATUS_READ holds a read token whose label policy
// shows only those series (tofu/grafana alloy.tf), placed by
// `platform-console box-status-values`.
//
// Each box also gets its last CHECKS checks for the card's status strip, oldest
// first. One check is one scrape interval (60 s): ok (the Gateway answered),
// down (it did not), or unknown (no point, so Alloy did not report). The strip
// starts at the box's first point, so a new box shows one check, then two.
//
// Missing samples mean unknown. Only a failed probe means offline.

export type BoxStatusEnv = {
  // JSON {"url","user","token"}: the stack's Prometheus query base.
  BOX_STATUS_READ?: string
}

type Read = { url: string; user: string; token: string }

// Now: the newest point in the last 3 minutes (status.alloy sends every
// 60 s). Missing samples are not failed probes.
const NOW =
  'max by (box) (last_over_time(probe_success{collector="alloy-status"}[3m]))'

export const CHECKS = 24
const STEP = 60
const RANGE =
  'max by (box) (last_over_time(probe_success{collector="alloy-status"}[1m]))'

export type Check = { at: string; state: 'ok' | 'unknown' | 'down' }
export type BoxStatus = { status: 'online' | 'offline'; checks: Check[] }

function parseRead(raw: string | undefined): Read | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<Read>
    if (
      typeof v.url === 'string' &&
      /^https:\/\/[a-z0-9.-]+\/api\/prom$/.test(v.url) &&
      typeof v.user === 'string' &&
      typeof v.token === 'string'
    )
      return v as Read
  } catch {
    // A bad value gives no status, as no value does.
  }
  return null
}

async function query(
  read: Read,
  promql: string,
  fetcher: typeof fetch
): Promise<Map<string, number>> {
  const res = await fetcher(
    `${read.url}/api/v1/query?query=${encodeURIComponent(promql)}`,
    {
      headers: {
        authorization: `Basic ${btoa(`${read.user}:${read.token}`)}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(3000),
    }
  )
  if (!res.ok) throw new Error(`grafana ${res.status}`)
  const body = (await res.json()) as {
    data?: {
      result?: { metric?: { box?: string }; value?: [number, string] }[]
    }
  }
  const out = new Map<string, number>()
  for (const r of body.data?.result ?? []) {
    const box = r.metric?.box
    const value = Number(r.value?.[1])
    if (box && Number.isFinite(value)) out.set(box, value)
  }
  return out
}

// Require the latest check to be good. Return its sample time so the
// runner can reject a success from before the install.
export async function gatewayCheck(
  env: BoxStatusEnv,
  box: string,
  fetcher: typeof fetch = fetch
): Promise<number | null> {
  const read = parseRead(env.BOX_STATUS_READ)
  if (!read || !/^[bc][0-9a-hjkmnp-tv-z]{5}$/.test(box)) return null
  try {
    const metric = `probe_success{collector="alloy-status",box="${box}",host="prod-gw-${box}-01"}`
    // Applying timestamp() to a comparison returns the evaluation time.
    const result = await query(
      read,
      `timestamp(${metric}) and (${metric} == 1)`,
      fetcher
    )
    return result.get(box) ?? null
  } catch {
    return null
  }
}

// The last CHECKS steps of RANGE: box id -> (step time in s -> value).
async function history(
  read: Read,
  end: number,
  fetcher: typeof fetch
): Promise<Map<string, Map<number, number>>> {
  const start = end - (CHECKS - 1) * STEP
  const res = await fetcher(
    `${read.url}/api/v1/query_range?query=${encodeURIComponent(RANGE)}` +
      `&start=${start}&end=${end}&step=${STEP}`,
    {
      headers: {
        authorization: `Basic ${btoa(`${read.user}:${read.token}`)}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(3000),
    }
  )
  if (!res.ok) throw new Error(`grafana ${res.status}`)
  const body = (await res.json()) as {
    data?: {
      result?: { metric?: { box?: string }; values?: [number, string][] }[]
    }
  }
  const out = new Map<string, Map<number, number>>()
  for (const r of body.data?.result ?? []) {
    const box = r.metric?.box
    if (!box) continue
    const points = new Map<number, number>()
    for (const [at, v] of r.values ?? []) {
      const value = Number(v)
      if (Number.isFinite(value)) points.set(Math.round(at), value)
    }
    out.set(box, points)
  }
  return out
}

function checksOf(points: Map<number, number> | undefined, end: number) {
  const checks: Check[] = []
  if (!points) return checks
  for (let i = CHECKS - 1; i >= 0; i--) {
    const at = end - i * STEP
    const v = points.get(at)
    // Before the box's first point there is no check yet.
    if (v === undefined && checks.length === 0) continue
    checks.push({
      at: new Date(at * 1000).toISOString(),
      state: v === undefined ? 'unknown' : v === 1 ? 'ok' : 'down',
    })
  }
  return checks
}

// Box id -> status and checks. A box with no entry has no status.
export async function boxStatuses(
  env: BoxStatusEnv,
  boxes: string[],
  fetcher: typeof fetch = fetch,
  nowMs: number = Date.now()
): Promise<Map<string, BoxStatus>> {
  const out = new Map<string, BoxStatus>()
  const read = parseRead(env.BOX_STATUS_READ)
  if (!read || boxes.length === 0) return out
  const end = Math.floor(nowMs / 1000 / STEP) * STEP
  try {
    const [now, past] = await Promise.all([
      query(read, NOW, fetcher),
      history(read, end, fetcher),
    ])
    for (const box of boxes) {
      const checks = checksOf(past.get(box), end)
      if (now.get(box) === 1) out.set(box, { status: 'online', checks })
      else if (now.get(box) === 0) out.set(box, { status: 'offline', checks })
    }
  } catch {
    return new Map()
  }
  return out
}
