import { createHash } from 'node:crypto'

const hub = 'https://clawhub.ai'
const npm = 'https://registry.npmjs.org/'
const idPattern = /^[a-z0-9][a-z0-9._-]{0,127}$/i
const namePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
const versionPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([a-z0-9-]+(?:\.[a-z0-9-]+)*))?(?:\+[a-z0-9.-]+)?$/i
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const requireValid = (ok) => {
  if (!ok) throw Error('Unverified plugin update')
}

async function metadata(url) {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) })
  requireValid(res.ok)
  return res.json()
}

function newer(target, current) {
  const a = versionPattern.exec(target)
  const b = versionPattern.exec(current)
  for (const i of [1, 2, 3]) {
    if (BigInt(a[i]) !== BigInt(b[i])) return BigInt(a[i]) > BigInt(b[i])
  }
  // A release outranks its prereleases. Build metadata has no precedence.
  if (!a[4] || !b[4]) return !a[4] && Boolean(b[4])
  const left = a[4].split('.')
  const right = b[4].split('.')
  for (const [i, x] of left.entries()) {
    const y = right[i]
    if (y === undefined) return true
    if (x === y) continue
    const numeric = /^\d+$/
    if (numeric.test(x) !== numeric.test(y)) return numeric.test(y)
    return numeric.test(x) ? BigInt(x) > BigInt(y) : x > y
  }
  return false
}

// The CLI currently emits text only. Never execute a suggested command, use
// arbitrary output as a spec, or guess a version on an unfamiliar response.
async function preview(run, get, id, record, row, channel, core) {
  const { version, source, spec } = record
  const isHub = source === 'clawhub'
  const name = isHub ? record.clawhubPackage : record.resolvedName
  requireValid(
    idPattern.test(id) &&
      typeof name === 'string' &&
      namePattern.test(name) &&
      versionPattern.test(version) &&
      record.integrity &&
      row.packageName === name &&
      row.packageVersion === version &&
      typeof row.enabled === 'boolean' &&
      (isHub
        ? record.clawhubUrl === hub && record.clawhubFamily === 'code-plugin'
        : source === 'npm' &&
          record.resolvedVersion === version &&
          (!record.registry || record.registry === npm) &&
          (!record.npmRegistry || record.npmRegistry === npm)),
  )
  const selector = spec?.replace(isHub ? /^clawhub:/ : /^npm:/, '')
  requireValid(
    selector === name ||
      (selector?.startsWith(name + '@') && /^[a-z0-9.*^~<>= |+-]+$/i.test(selector.slice(name.length + 1))),
  )
  const pinned = selector === name + '@' + version
  const output = await run(['plugins', 'update', id, '--dry-run'])
  const line = output.trim().split(/\r?\n/).at(-1)
  const prefix = 'Would update ' + id + ': ' + version + ' -> '
  const base = { id, source, name, version, enabled: row.enabled }
  const url = hub + '/api/v1/packages/' + encodeURIComponent(name)
  let target
  if (line.startsWith(prefix) && line.endsWith('.')) {
    target = line.slice(prefix.length, -1)
  } else if (pinned && line.startsWith(id + ' is pinned to ' + spec + ' (installed ' + version + '); ')) {
    target = line.match(/(?:registry|ClawHub) (?:latest|beta) resolves to ([\w.+-]+?)\. /)?.[1]
  } else if (line === id + ' is up to date (' + version + ').') {
    // Community ClawHub exact pins do not get OpenClaw's newer-pin hint.
    if (!pinned || !isHub || !['stable', 'beta'].includes(channel)) return { ...base, state: 'current' }
    const pkg = (await get(url)).package
    requireValid(pkg.name === name && pkg.runtimeId === id)
    if (pkg.isOfficial) return { ...base, state: 'current' }
    target = pkg.tags?.[channel === 'beta' ? 'beta' : 'latest']
    if (target === version) return { ...base, state: 'current' }
  } else {
    return { ...base, state: 'Native preview refused or incompatible. Review the installed selector.' }
  }
  requireValid(typeof target === 'string' && versionPattern.test(target))
  const prerelease = versionPattern.exec(target)[4]
  if (!newer(target, version) || (pinned && prerelease && !['beta', 'dev'].includes(channel)))
    return { ...base, state: 'No newer release on the selected channel.' }

  let integrity, publisher, declared
  if (isHub) {
    const release = await get(url + '/versions/' + target)
    const v = release.version
    requireValid(
      release.package.name === name &&
        release.package.family === 'code-plugin' &&
        v.version === target &&
        v.verification?.scanStatus === 'clean' &&
        /^[a-f0-9]{64}$/.test(v.artifact?.sha256),
    )
    const minimum = v.compatibility?.minGatewayVersion
    if (minimum && !versionPattern.test(minimum)) throw Error('Unknown gateway minimum')
    if (minimum && newer(minimum, core)) return { ...base, state: 'Requires OpenClaw ' + minimum }
    integrity = 'sha256-' + Buffer.from(v.artifact.sha256, 'hex').toString('base64')
    publisher = (await get(url)).owner?.handle
    declared = v.pluginManifestSummary?.contracts
  } else {
    const v = await get(npm + encodeURIComponent(name) + '/' + target)
    requireValid(
      v.name === name && v.version === target && /^sha512-[A-Za-z0-9+/]{86}==$/.test(v.dist?.integrity),
    )
    integrity = v.dist.integrity
    publisher = v._npmUser?.name
    declared = v.openclaw?.contracts
  }
  const added =
    declared &&
    Object.entries(declared).flatMap(([key, values]) =>
      idPattern.test(key) && Array.isArray(values)
        ? values
            .filter(
              (v) =>
                typeof v === 'string' && idPattern.test(v) && !record.acceptedSurface?.[key]?.includes(v),
            )
            .map((v) => key + '.' + v)
        : [],
    )
  return {
    ...base,
    state: 'available',
    target,
    integrity,
    pinned,
    publisher: typeof publisher === 'string' && idPattern.test(publisher) ? publisher : 'unavailable',
    permissions: added?.length
      ? 'Declared additions: ' + added.join(', ')
      : 'Full permission diff unavailable',
    binding: hash([core, channel, record, row, declared]),
  }
}

export async function updates(run, get = metadata, channel = 'stable', only) {
  const { current } = await run(['plugins', 'registry', '--json'])
  const core = (await run(['--version'])).match(/^OpenClaw (\d+\.\d+\.\d+)/)?.[1]
  requireValid(core && current?.installRecords && Array.isArray(current.plugins))
  const result = []
  for (const [id, record] of Object.entries(current.installRecords)) {
    if (only && only !== id) continue
    const rows = current.plugins.filter((p) => (p.installOwner ?? p.pluginId) === id || p.pluginId === id)
    if (
      rows.length !== 1 ||
      rows[0].pluginId !== id ||
      (rows[0].installOwner && rows[0].installOwner !== id) ||
      rows[0].origin === 'bundled' ||
      !['npm', 'clawhub'].includes(record?.source)
    ) {
      result.push({ id, state: 'Requires operator review of package ownership or source.' })
      continue
    }
    try {
      const plan = await preview(run, get, id, record, rows[0], channel, core)
      // The native preview may download a package. Discard a plan if ownership
      // or settings changed while waiting for the registry.
      if (only && plan.target) {
        const latest = (await run(['plugins', 'registry', '--json'])).current
        const owned = latest.plugins.filter(
          (p) => (p.installOwner ?? p.pluginId) === id || p.pluginId === id,
        )
        requireValid(hash([record, rows]) === hash([latest.installRecords[id], owned]))
      }
      result.push(plan)
    } catch {
      result.push({
        id,
        state: 'Cannot verify receipt, compatibility or release. Check registry and retry.',
      })
    }
  }
  if (!only)
    result.push({
      state: 'Bundled plugins follow OpenClaw',
      bundled: current.plugins.filter((p) => p.origin === 'bundled' && p.enabled).map((p) => p.pluginId),
    })
  return result
}
