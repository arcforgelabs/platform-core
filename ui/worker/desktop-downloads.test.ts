import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleApi, type Env } from './index'
import type { AccountsDirectory } from './keycloak'
import { selectDesktop } from './routes/desktop-downloads'

const digest = 'sha256:' + 'a'.repeat(64)
function release(version: string, platform: 'windows' | 'ubuntu' | 'mac') {
  const windows = platform === 'windows'
  const mac = platform === 'mac'
  const track = windows ? 'windows' : 'linux-native'
  const file = mac
    ? `OpenClaw-${version}.dmg`
    : windows
      ? `arc-forge-openclaw-windows_${version}_x64.zip`
      : `arc-forge-openclaw-linux-native_${version}_amd64.deb`
  return {
    tag_name: (mac ? 'v' : 'desktop-v') + version,
    published_at: '2026-12-20T12:00:00Z',
    draft: false,
    prerelease: !mac,
    body: `<!-- arcforge-approved ${platform} ${digest} -->`,
    assets: [file, 'build-' + track + '.json', 'SHA256SUMS-' + track].map(
      (name) => ({
        name,
        id: windows ? 1 : 2,
        state: 'uploaded',
        size: 100,
        digest,
      })
    ),
  }
}
const win = release('2026.12.16-arcforge.3', 'windows')
const linux = release('2026.12.4-arcforge.6', 'ubuntu')
const mac = release('2026.12.16', 'mac')
const get = (path: string, staff = false) =>
  handleApi(
    new Request('https://console.example/api/desktop/' + path),
    { STAFF_ACCOUNT_ID: 'staff' } as Env,
    {
      verify: async () => ({
        uid: 'member',
        email: 'member@example.test',
        name: 'Member',
        orgs: [],
      }),
      directory: {
        membershipsOf: async () => [
          { id: staff ? 'staff' : 'customer', role: 'owner', name: 'Account' },
        ],
      } as unknown as AccountsDirectory,
    }
  )
describe('approved desktop downloads', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('keeps historical approval on the original tag', () => {
    const original = release('2026.12.16-arcforge.2', 'windows')
    for (const item of [original, structuredClone(win)]) {
      item.body = ''
      item.assets[0].digest =
        'sha256:8315f5bdee28c267a331b2c97d605f11601644ea5109a1013fea4ff143006c76'
      expect(selectDesktop([item], 'windows')?.tag).toBe(
        item === original ? original.tag_name : undefined
      )
    }
  })
  it('resolves each platform independently and only from complete approved assets', async () => {
    const other = release('2026.12.20-arcforge.1', 'windows')
    const api = vi.fn(async (url: string) =>
      url.includes('/assets/')
        ? Response.redirect(
            'https://release-assets.githubusercontent.com/' +
              url.split('/').pop(),
            302
          )
        : Response.json([
            { ...other, draft: true },
            { ...other, body: '' },
            { ...other, assets: other.assets.slice(0, 2) },
            {
              ...other,
              assets: other.assets.map((a) => ({
                ...a,
                digest: 'sha256:' + 'b'.repeat(64),
              })),
            },
            win,
            linux,
          ])
    )
    vi.stubGlobal('fetch', api)
    for (const [name, r] of [
      ['windows', win],
      ['ubuntu', linux],
    ] as const) {
      const base = 'https://github.com/arcforgelabs/openclaw/releases/'
      const response = await get(name + '/download')
      expect(response.status).toBe(302)
      expect(response.headers.get('Location')).toBe(
        'https://release-assets.githubusercontent.com/' + r.assets[0].id
      )
      expect((await get(name + '/guide')).headers.get('Location')).toBe(
        base + 'tag/' + r.tag_name
      )
    }
  })
  it('never falls back to a reused filename for a removed or redirected asset', async () => {
    for (const result of [
      new Response(null, { status: 404 }),
      Response.redirect('https://example.com/', 302),
    ]) {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(Response.json([win]))
          .mockResolvedValueOnce(result)
      )
      expect((await get('windows/download')).status).toBe(503)
    }
  })
  it('downloads the universal DMG from the latest stable upstream release', async () => {
    const api = vi.fn(async () => Response.json(mac))
    vi.stubGlobal('fetch', api)
    const res = await get('mac/download')
    expect(api).toHaveBeenCalledWith(
      'https://api.github.com/repos/openclaw/openclaw/releases/latest',
      expect.anything()
    )
    expect(res.headers.get('Location')).toBe(
      'https://github.com/openclaw/openclaw/releases/download/v2026.12.16/OpenClaw-2026.12.16.dmg'
    )
  })
  it('fails closed on missing installers or API errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ ...mac, prerelease: true }))
        .mockResolvedValueOnce(Response.json({ ...mac, assets: [] }))
        .mockRejectedValueOnce(new Error('offline'))
    )
    for (const path of ['mac/download', 'mac/download', 'ubuntu/download'])
      expect((await get(path)).status).toBe(503)
  })
  it('checks live staff membership even for a customer owner with a copied link', async () => {
    for (const action of ['guide', 'download']) {
      expect((await get('chromium/' + action)).status).toBe(404)
      const response = await get('chromium/' + action, true)
      expect(response.headers.get('Cache-Control')).toContain('no-store')
      expect(response.headers.get('Location')).toBe(
        'https://github.com/arcforgelabs/platform/releases/' +
          (action === 'guide'
            ? 'tag/arc-cef-linux-approved'
            : 'download/arc-cef-linux-approved/arc-cef-desktop_amd64.deb')
      )
    }
  })
})
