// The OpenClaw Control UI theme engine, ported from openclaw/openclaw at
// d9094aba0605 (MIT, Copyright (c) 2026 OpenClaw Foundation):
// packages/gateway-protocol/src/theme-ids.ts and theme.ts (BUILTIN_THEMES),
// ui/src/app/theme.ts (parseThemeSelection, resolveTheme,
// syncThemePaletteStylesheet) and ui/src/app/typography.ts (theme faces).
// Left out: gateway theme catalogs, imported custom themes, mascots and
// background artwork. public/theme-boot.js repeats resolveTheme() for the
// first paint; keep the two in step.

export const BUILTIN_THEME_IDS = [
  'claw',
  'knot',
  'dash',
  'absolutely',
  'tide',
  'beacon',
  'phosphor',
  'crt',
  'manuscript',
  'rose',
  'miami',
] as const

export type ThemeName = (typeof BUILTIN_THEME_IDS)[number]
export type ThemeMode = 'system' | 'light' | 'dark'
type ThemeFamily = Exclude<ThemeName, 'claw' | 'knot'> | 'openknot'
export type ResolvedTheme =
  'dark' | 'light' | ThemeFamily | `${ThemeFamily}-light`

// Arc Forge is Knot: crimson on true black or clean white, with Geist.
export const DEFAULT_THEME: ThemeName = 'knot'
export const DEFAULT_MODE: ThemeMode = 'dark'
export const THEME_STORAGE_KEY = 'platform.console.theme.v1'

export const BUILTIN_THEMES: readonly {
  id: ThemeName
  name: string
  description: string
}[] = [
  {
    id: 'claw',
    name: 'Claw',
    description:
      'Signature coral red and teal on charcoal or pale surfaces, with Instrument Sans throughout. A balanced everyday workspace.',
  },
  {
    id: 'knot',
    name: 'Knot',
    description:
      'Crimson accents on true black or clean white, with Geist typography. Sharp, minimal, and high contrast.',
  },
  {
    id: 'dash',
    name: 'Dash',
    description:
      'Toasted caramel on deep cocoa or warm cream, with DM Sans controls and Fraunces serif chat. Warm and bookish.',
  },
  {
    id: 'absolutely',
    name: 'Absolutely',
    description:
      'Terracotta clay on warm graphite or soft cream, with Space Grotesk controls and Lora serif chat. Quiet editorial character.',
  },
  {
    id: 'tide',
    name: 'Tide',
    description:
      'Steel cyan on cool slate or pale blue-gray, with IBM Plex Sans throughout. Calm, technical, and understated.',
  },
  {
    id: 'beacon',
    name: 'Beacon',
    description:
      'High-visibility amber on black or white, bold focus rings, and Atkinson Hyperlegible typography. Designed for maximum readability.',
  },
  {
    id: 'phosphor',
    name: 'Phosphor',
    description:
      'Luminous green on green-tinted black or pale green, with JetBrains Mono throughout. A classic green terminal atmosphere.',
  },
  {
    id: 'crt',
    name: 'CRT',
    description:
      'White phosphor and amber on tube black, with a light counterpart, JetBrains Mono, and nearly square corners. A retro computer console.',
  },
  {
    id: 'manuscript',
    name: 'Manuscript',
    description:
      'Lapis blue and gold on aged paper, with a dark reading-room variant and Lora serif throughout. A quiet illuminated manuscript.',
  },
  {
    id: 'rose',
    name: 'Rosé',
    description:
      'Dried rose and gold on deep plum-gray or soft rose-tinted cream, with DM Sans. Gentle, muted, and warm.',
  },
  {
    id: 'miami',
    name: 'Miami',
    description:
      'Hot magenta and cyan on violet-black or pale lavender, with Space Grotesk. Bright neon energy and a synthwave character.',
  },
]

export function isThemeName(value: unknown): value is ThemeName {
  return BUILTIN_THEME_IDS.some((id) => id === value)
}

function normalizeThemeMode(value: unknown): ThemeMode | undefined {
  return value === 'system' || value === 'light' || value === 'dark'
    ? value
    : undefined
}

export function parseThemeSelection(
  themeRaw: unknown,
  modeRaw: unknown
): { theme: ThemeName; mode: ThemeMode } {
  return {
    theme: isThemeName(themeRaw) ? themeRaw : DEFAULT_THEME,
    mode: normalizeThemeMode(modeRaw) ?? DEFAULT_MODE,
  }
}

export function resolveTheme(theme: ThemeName, mode: ThemeMode): ResolvedTheme {
  let resolvedMode = mode
  if (resolvedMode === 'system') {
    resolvedMode = globalThis.matchMedia('(prefers-color-scheme: light)')
      .matches
      ? 'light'
      : 'dark'
  }
  if (theme === 'claw') {
    return resolvedMode
  }
  const family = theme === 'knot' ? 'openknot' : theme
  return resolvedMode === 'light' ? `${family}-light` : family
}

/** Publish theme colors only after their stylesheet is available. */
export function syncThemePaletteStylesheet(
  theme: ThemeName,
  ready: () => void
): void {
  if (typeof document === 'undefined' || theme === 'claw') {
    ready()
    return
  }
  // Retain the built-in families once visited. Their exclusive selectors
  // leave the previous theme intact during loading and make repeat switches synchronous.
  const id = `openclaw-theme-palette-${theme}`
  const existing = document.getElementById(id)
  if (existing instanceof HTMLLinkElement && existing.sheet) {
    ready()
    return
  }
  const link =
    existing instanceof HTMLLinkElement
      ? existing
      : document.createElement('link')
  const finish = (event: Event) => {
    link.removeEventListener('load', finish)
    link.removeEventListener('error', finish)
    if (event.type === 'error') {
      // Failed assets must not strand startup; normal CSS defaults stay readable.
      // Remove the failed link so a later selection can retry rather than wait forever.
      // eslint-disable-next-line no-console
      console.error(
        `Theme palette failed to load; reload to retry: ${link.href}`
      )
      link.remove()
    }
    ready()
  }
  link.addEventListener('load', finish)
  link.addEventListener('error', finish)
  if (!existing) {
    link.id = id
    link.rel = 'stylesheet'
    link.href = `/themes/${theme}.css`
    document.head.append(link)
  }
}

type Typeface =
  | 'arcforge-petch'
  | 'instrument-sans'
  | 'geist'
  | 'dm-sans'
  | 'ibm-plex-sans'
  | 'space-grotesk'
  | 'atkinson-hyperlegible'
  | 'fraunces'
  | 'lora'
  | 'jetbrains-mono'

const THEME_TYPEFACES: Record<ThemeName, { ui: Typeface; chat: Typeface }> = {
  claw: { ui: 'instrument-sans', chat: 'instrument-sans' },
  knot: { ui: 'geist', chat: 'geist' },
  dash: { ui: 'dm-sans', chat: 'fraunces' },
  absolutely: { ui: 'space-grotesk', chat: 'lora' },
  tide: { ui: 'ibm-plex-sans', chat: 'ibm-plex-sans' },
  beacon: { ui: 'atkinson-hyperlegible', chat: 'atkinson-hyperlegible' },
  phosphor: { ui: 'jetbrains-mono', chat: 'jetbrains-mono' },
  crt: { ui: 'jetbrains-mono', chat: 'jetbrains-mono' },
  manuscript: { ui: 'lora', chat: 'lora' },
  rose: { ui: 'dm-sans', chat: 'dm-sans' },
  miami: { ui: 'space-grotesk', chat: 'space-grotesk' },
}

// Load faces only when selected; retain them so switching never replaces an
// already loaded stylesheet.
export function loadTypefaceStylesheet(face: Typeface): void {
  const id = `openclaw-typeface-${face}`
  if (document.getElementById(id)) return
  const link = document.createElement('link')
  link.id = id
  link.rel = 'stylesheet'
  link.href = `/fonts/${face}.css`
  link.addEventListener('error', () => link.remove(), { once: true })
  document.head.append(link)
}

export function syncTypefaceStylesheets(theme: ThemeName): void {
  if (typeof document === 'undefined') return
  const faces = THEME_TYPEFACES[theme]
  loadTypefaceStylesheet(faces.ui)
  loadTypefaceStylesheet(faces.chat)
  // base.css --mono names JetBrains Mono for every theme's code spans.
  loadTypefaceStylesheet('jetbrains-mono')
}

/** Sets the attributes every theme stylesheet selects on. */
export function applyTheme(
  theme: ThemeName,
  mode: ThemeMode
): 'light' | 'dark' {
  const root = document.documentElement
  const resolved = resolveTheme(theme, mode)
  const resolvedMode = resolved.endsWith('light') ? 'light' : 'dark'
  root.dataset.themeId = theme
  root.dataset.theme = resolved
  root.dataset.themeMode = resolvedMode
  root.dataset.themeResolved = resolvedMode
  root.style.colorScheme = resolvedMode
  return resolvedMode
}
