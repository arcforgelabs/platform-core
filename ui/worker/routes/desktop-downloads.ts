import { json, type Route } from './context'

type Release = {
  tag_name: string
  published_at: string | null
  draft: boolean
  prerelease: boolean
  body?: string | null
  assets: {
    id: number
    digest?: string | null
    name: string
    state: string
    size: number
  }[]
}

const fork = 'arcforgelabs/openclaw'
const upstream = 'openclaw/openclaw'
const desktopTag = /^desktop-v(\d{4}\.\d{1,2}\.\d{1,2}-arcforge\.\d+)$/
const macTag = /^v(\d{4}\.\d{1,2}\.\d{1,2})$/

// The two installers approved before the release-note convention.
const previousVersion = {
  windows: '2026.12.16-arcforge.2',
  ubuntu: '2026.12.4-arcforge.5',
}
const previous = {
  windows:
    'sha256:8315f5bdee28c267a331b2c97d605f11601644ea5109a1013fea4ff143006c76',
  ubuntu:
    'sha256:06a8cd0efca04d7541bc8bf57d0998b49ddbd3f0c63731d4d04ee40338414ce7',
}

// Publication follows the desktop pilot. A draft, WSL build or source-only
// release cannot replace an approved installer for a different platform.
export function selectDesktop(
  releases: Release[],
  platform: 'windows' | 'ubuntu' | 'mac'
) {
  const mac = platform === 'mac'
  const windows = platform === 'windows'
  const tag = mac ? macTag : desktopTag
  for (const release of releases
    .filter((r) => r.published_at && !r.draft)
    .sort(
      (a, b) => Date.parse(b.published_at!) - Date.parse(a.published_at!)
    )) {
    const version = tag.exec(release.tag_name)?.[1]
    if (!version || (mac && release.prerelease)) continue
    const file = mac
      ? `OpenClaw-${version}.dmg`
      : windows
        ? `arc-forge-openclaw-windows_${version}_x64.zip`
        : `arc-forge-openclaw-linux-native_${version}_amd64.deb`
    if (platform !== 'mac') {
      const digest = release.assets.find((a) => a.name === file)?.digest
      if (!digest || !/^sha256:[a-f0-9]{64}$/.test(digest)) continue
      const approval = `<!-- arcforge-approved ${platform} ${digest} -->`
      if (
        (version !== previousVersion[platform] ||
          digest !== previous[platform]) &&
        !release.body?.split(/\r?\n/).includes(approval)
      )
        continue
    }
    const track = windows ? 'windows' : 'linux-native'
    const required = mac
      ? [file]
      : [file, `SHA256SUMS-${track}`, `build-${track}.json`]
    if (
      required.every((name) =>
        release.assets.some(
          (a) => a.name === name && a.state === 'uploaded' && a.size > 0
        )
      )
    ) {
      return {
        tag: release.tag_name,
        file,
        id: release.assets.find((a) => a.name === file)?.id,
      }
    }
  }
}

async function github(path: string) {
  const response = await fetch('https://api.github.com/repos/' + path, {
    headers: {
      'User-Agent': 'ArcForge-Console',
      Accept: 'application/vnd.github+json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
    cf: {
      cacheEverything: true,
      cacheTtlByStatus: { '200': 300, '400-599': -1 },
    },
  })
  if (!response.ok) throw new Error('Release list unavailable')
  return response.json<Release | Release[]>()
}

async function resolvePublic(platform: 'windows' | 'ubuntu' | 'mac') {
  if (platform === 'mac') {
    const latest = await github(upstream + '/releases/latest')
    if (!Array.isArray(latest)) return selectDesktop([latest], platform)
    return
  }
  // Windows and native Ubuntu ship independently, including prereleases.
  for (let page = 1; page <= 5; page++) {
    const releases = await github(`${fork}/releases?per_page=100&page=${page}`)
    if (!Array.isArray(releases)) return
    const build = selectDesktop(releases, platform)
    if (build || releases.length < 100) return build
  }
}

// A replacement under the same tag and filename gets a different asset ID.
// Ask GitHub for the signed URL of the exact approved file, never its bytes.
async function assetLocation(id?: number) {
  if (!id || !Number.isSafeInteger(id) || id < 1) return
  const response = await fetch(
    'https://api.github.com/repos/' + fork + '/releases/assets/' + id,
    {
      headers: {
        'User-Agent': 'ArcForge-Console',
        Accept: 'application/octet-stream',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
    }
  )
  await response.body?.cancel()
  const location = response.headers.get('Location')
  if (response.status !== 302 || !location) return
  const url = new URL(location)
  if (
    url.origin === 'https://release-assets.githubusercontent.com' &&
    !url.username &&
    !url.password
  )
    return url.href
}

export const desktopPath =
  /^\/api\/desktop\/(windows|ubuntu|mac|chromium)\/(download|guide)$/

export const handleDesktopDownloads: Route = async (
  request,
  { url, dir, staffAccount, identity }
) => {
  const match = desktopPath.exec(url.pathname)
  if (!match || request.method !== 'GET') return null
  const [, platform, action] = match
  let repo: string
  let build
  if (platform === 'chromium') {
    if (
      !staffAccount ||
      !dir ||
      !identity.uid ||
      !(await dir.membershipsOf(identity.uid)).some(
        (a) => a.id === staffAccount
      )
    )
      return json({ error: 'not found' }, 404)
    // GitHub independently checks access. Never proxy a staff token or asset.
    repo = 'arcforgelabs/platform'
    build = { tag: 'arc-cef-linux-approved', file: 'arc-cef-desktop_amd64.deb' }
  } else {
    if (platform !== 'windows' && platform !== 'ubuntu' && platform !== 'mac')
      return null
    repo = platform === 'mac' ? upstream : fork
    build = await resolvePublic(platform).catch(() => undefined)
  }
  const exact = action === 'download' && repo === fork
  const signed =
    exact && build && 'id' in build
      ? await assetLocation(build.id).catch(() => undefined)
      : undefined
  if (!build || (exact && !signed))
    return json(
      { error: 'The approved download is unavailable. Try again later.' },
      503
    )
  const path =
    action === 'guide'
      ? 'tag/' + build.tag
      : `download/${build.tag}/${build.file}`
  return new Response(null, {
    status: 302,
    headers: {
      Location: signed ?? `https://github.com/${repo}/releases/${path}`,
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}
