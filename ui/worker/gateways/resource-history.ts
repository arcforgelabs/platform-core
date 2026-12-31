/** Only the numeric subset of OpenClaw system.info / node host stats.
 * Never pass through upstream disk paths, addresses or machine identities. */
type StockStats = {
  cpuCount?: number
  loadAverage?: readonly number[]
  memoryTotalBytes?: number
  memoryFreeBytes?: number
  diskTotalBytes?: number
  diskAvailableBytes?: number
}
export type Measurement = {
  observedAt: number
} & (
  | { stats: StockStats }
  | {
      cpuPercent: number | null
      memoryBytes: number | null
      storageBytes: number | null
    }
)

function bytes(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null
}
function usage(capacity: unknown, free: unknown) {
  const total = bytes(capacity)
  const available = bytes(free)
  return {
    capacity: total || null,
    used:
      total && available !== null && available <= total
        ? total - available
        : null,
  }
}
function project(sample: Measurement) {
  const { observedAt } = sample
  if (!('stats' in sample)) {
    const cpu = sample.cpuPercent
    return {
      observedAt,
      cpuPercent:
        cpu !== null && Number.isFinite(cpu) && cpu >= 0 && cpu <= 100
          ? cpu
          : null,
      memoryBytes: bytes(sample.memoryBytes),
      storageBytes: bytes(sample.storageBytes),
    }
  }
  const stats = sample.stats ?? {}
  const memory = usage(stats.memoryTotalBytes, stats.memoryFreeBytes)
  const disk = usage(stats.diskTotalBytes, stats.diskAvailableBytes)
  const load = stats.loadAverage
  const cpuCount = bytes(stats.cpuCount)
  return {
    observedAt,
    cpuPercent: null,
    cpuCount: cpuCount && cpuCount <= 4096 ? cpuCount : null,
    loadAverage:
      Array.isArray(load) &&
      load.length === 3 &&
      load.every((v) => Number.isFinite(v) && v >= 0)
        ? [...load]
        : null,
    memoryBytes: memory.used,
    memoryTotalBytes: memory.capacity,
    storageBytes: disk.used,
    storageTotalBytes: disk.capacity,
  }
}

// The request's authorized snapshot owns the series. Never retain samples
// across accounts, actors, grants, pairings or Worker requests.
export function resourceHistory(
  samples: Measurement[],
  now: number,
  node: boolean
) {
  const gap = node ? 120_000 : 30_000
  const rows = samples
    .filter(
      (s) =>
        Number.isSafeInteger(s.observedAt) &&
        s.observedAt >= 0 &&
        s.observedAt <= now
    )
    .sort((a, b) => b.observedAt - a.observedAt)
  const history = []
  let last = now
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (last - row.observedAt > gap || history.length === 120) break
    const point = project(row)
    while (rows[i + 1]?.observedAt === row.observedAt) {
      if (JSON.stringify(project(rows[++i])) !== JSON.stringify(point))
        return history.length ? history.reverse() : null
    }
    history.push(point)
    last = row.observedAt
  }
  return history.length ? history.reverse() : null
}
