// Resolve at click time, including links copied into a setup prompt.
function desktop(platform: 'mac' | 'windows' | 'ubuntu' | 'chromium') {
  const base = new URL('/api/desktop/' + platform + '/', window.location.origin)
  return {
    href: new URL('download', base).href,
    installGuide: new URL('guide', base).href,
  }
}

export function desktopDownloads(staff: boolean) {
  return {
    windows: desktop('windows'),
    mac: desktop('mac'),
    ubuntu: desktop(staff ? 'chromium' : 'ubuntu'),
    publicUbuntu: desktop('ubuntu'),
    staff,
  }
}

export type DesktopDownloads = ReturnType<typeof desktopDownloads>

export const DOWNLOADS = {
  windowsNode: {
    label: 'Windows Companion',
    file: 'OpenClaw Companion',
    href: 'https://github.com/openclaw/openclaw-windows-node/releases/latest/download/OpenClawCompanion-Setup-x64.exe',
  },
  linux: {
    label: 'Linux',
    file: 'OpenClaw AppImage or .deb',
    href: 'https://github.com/openclaw/openclaw/releases/latest',
  },
} as const

// Connect a computer passes Cloudflare Access with the person's WARP sign-in
// (tofu/keycloak warp.tf): the desktop apps have no Access sign-in of their own.
export const WARP = {
  href: 'https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/download/',
  team: 'arcforgelabs',
} as const
