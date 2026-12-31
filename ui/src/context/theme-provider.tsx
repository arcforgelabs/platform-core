import { createContext, useContext, useEffect, useState } from 'react'
import {
  applyTheme,
  parseThemeSelection,
  syncThemePaletteStylesheet,
  syncTypefaceStylesheets,
  THEME_STORAGE_KEY,
  type ThemeMode,
  type ThemeName,
} from '@/lib/theme'

// The upstream pair: a theme family and a mode. public/theme-boot.js reads
// the same stored value before the first paint.
type Selection = { theme: ThemeName; themeMode: ThemeMode }

type ThemeProviderState = {
  theme: ThemeName
  mode: ThemeMode
  resolvedMode: 'light' | 'dark'
  setTheme: (theme: ThemeName) => void
  setMode: (mode: ThemeMode) => void
}

function readSaved(): Partial<Selection> | null {
  try {
    return JSON.parse(localStorage.getItem(THEME_STORAGE_KEY) ?? 'null')
  } catch {
    return null
  }
}

function load(): Selection {
  const saved = readSaved()
  // Arc Forge has one theme, Knot, in light and dark (24 Nov 2026):
  // a theme saved before then is ignored.
  const { theme, mode } = parseThemeSelection('knot', saved?.themeMode)
  return { theme, themeMode: mode }
}

function save(selection: Selection) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(selection))
  } catch {
    // Private windows can refuse storage; the choice lasts for this visit.
  }
}

const ThemeContext = createContext<ThemeProviderState | null>(null)

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [selection, setSelection] = useState<Selection>(load)
  const [resolvedMode, setResolvedMode] = useState<'light' | 'dark'>('dark')

  useEffect(() => {
    const { theme, themeMode } = selection
    const media = window.matchMedia('(prefers-color-scheme: light)')
    let live = true
    const publish = () => {
      if (!live) return
      const mode = applyTheme(theme, themeMode)
      setResolvedMode(mode)
      // The browser bar takes the page colour.
      const bg = getComputedStyle(document.documentElement)
        .getPropertyValue('--bg-content')
        .trim()
      if (bg)
        document
          .querySelector("meta[name='theme-color']")
          ?.setAttribute('content', bg)
    }
    syncTypefaceStylesheets(theme)
    // Switch only once the new palette has loaded, as upstream does.
    syncThemePaletteStylesheet(theme, publish)
    const onSystem = () => themeMode === 'system' && publish()
    media.addEventListener('change', onSystem)
    return () => {
      live = false
      media.removeEventListener('change', onSystem)
    }
  }, [selection])

  const update = (patch: Partial<Selection>) =>
    setSelection((current) => {
      const next = { ...current, ...patch }
      save(next)
      return next
    })

  return (
    <ThemeContext
      value={{
        theme: selection.theme,
        mode: selection.themeMode,
        resolvedMode,
        setTheme: (theme) => update({ theme }),
        setMode: (themeMode) => update({ themeMode }),
      }}
    >
      {children}
    </ThemeContext>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export const useTheme = () => {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('useTheme must be used within a ThemeProvider')
  return context
}
