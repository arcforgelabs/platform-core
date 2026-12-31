import { correlate } from './alloy'

type Host = Parameters<typeof correlate>[0]
type Series = Parameters<typeof correlate>[1]
type Observation = { host: Host; reference: 'online' | 'offline' | 'unknown' }

// Operator-only replay. Use one trusted inventory snapshot and the two
// existing metric series from the same interval. Never write to live tables.
export function compareShadow(
  batch: Observation[],
  series: Series,
  now: number
) {
  const counts = {
    matched: 0,
    disagreed: 0,
    unknown: 0,
    falseOffline: 0,
    falseRecovery: 0,
    ambiguous: 0,
  }
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const { host } of batch) {
    const id = host.target.computerId
    if (seen.has(id)) duplicates.add(id)
    seen.add(id)
  }
  for (const { host, reference } of batch) {
    if (duplicates.has(host.target.computerId)) {
      counts.ambiguous++
      continue
    }
    const sample = correlate(host, series, now)
    if (!sample || sample.state === 'unknown' || reference === 'unknown') {
      counts.unknown++
      continue
    }
    if (sample.state === 'offline' && reference === 'online') {
      counts.falseOffline++
      counts.disagreed++
    } else if (sample.state === 'connected' && reference === 'offline') {
      counts.falseRecovery++
      counts.disagreed++
    } else counts.matched++
  }
  return counts
}
