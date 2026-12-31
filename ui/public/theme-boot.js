// First-paint theme, from the OpenClaw Control UI index.html boot script
// (openclaw/openclaw d9094aba0605, MIT). A file, not inline, because the
// console's script-src is 'self'. Keep in step with resolveTheme() in
// src/lib/theme.ts and the files in public/themes.
;(function () {
  var THEMES = {
    claw: 1,
    knot: 1,
    dash: 1,
    absolutely: 1,
    tide: 1,
    beacon: 1,
    phosphor: 1,
    crt: 1,
    manuscript: 1,
    rose: 1,
    miami: 1,
  }
  var MODES = { system: 1, light: 1, dark: 1 }
  try {
    var raw = localStorage.getItem('platform.console.theme.v1')
    var s = raw ? JSON.parse(raw) : null
    var m = s && s.themeMode
    // Arc Forge has one theme, Knot, in light and dark (24 Nov 2026).
    var theme = 'knot'
    var mode = MODES[m] ? m : 'dark'
    if (mode === 'system') {
      mode = window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
    }
    // family -> [dark, light] resolved names.
    var FAMILIES = {
      knot: ['openknot', 'openknot-light'],
      dash: ['dash', 'dash-light'],
      absolutely: ['absolutely', 'absolutely-light'],
      tide: ['tide', 'tide-light'],
      beacon: ['beacon', 'beacon-light'],
      phosphor: ['phosphor', 'phosphor-light'],
      crt: ['crt', 'crt-light'],
      manuscript: ['manuscript', 'manuscript-light'],
      rose: ['rose', 'rose-light'],
      miami: ['miami', 'miami-light'],
    }
    var pair = FAMILIES[theme]
    var resolved = pair
      ? pair[mode === 'light' ? 1 : 0]
      : mode === 'light'
        ? 'light'
        : 'dark'
    if (pair) {
      // Script-created links need explicit render blocking before first paint.
      var palette = document.createElement('link')
      palette.rel = 'stylesheet'
      palette.setAttribute('blocking', 'render')
      palette.id = 'openclaw-theme-palette-' + theme
      palette.onerror = function () {
        palette.remove()
      }
      palette.href = '/themes/' + theme + '.css'
      document.head.appendChild(palette)
    }
    var root = document.documentElement
    var resolvedMode = resolved.indexOf('light') !== -1 ? 'light' : 'dark'
    root.setAttribute('data-theme-id', theme)
    root.setAttribute('data-theme', resolved)
    root.setAttribute('data-theme-mode', resolvedMode)
    root.setAttribute('data-theme-resolved', resolvedMode)
  } catch (e) {}
})()
