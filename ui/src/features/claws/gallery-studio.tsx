import { type CSSProperties, type ReactNode, useEffect, useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
import {
  CornerUpLeft,
  Tags,
  Ribbon,
  Bookmark,
  Crown,
  Star,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { loadTypefaceStylesheet } from '@/lib/theme'
import { useTheme } from '@/context/theme-provider'
import { Switch } from '@/components/ui/switch'
import {
  DisconnectedBricks,
  OfflineStreams,
  maxStreams,
  maxBricks,
  AgentSelection,
  PrimaryMarker,
  markers,
} from './gallery-selection'

// Keep stored preset IDs stable when narrowing the list to Arc Forge faces.
const fonts = [
  { id: 0, name: 'Geist', face: 'geist' },
  { id: 9, name: 'Arcforge Petch', face: 'arcforge-petch' },
  { id: 6, name: 'JetBrains Mono', face: 'jetbrains-mono' },
] as const
const grids = ['Off', 'Light only', 'Dark only', 'Both']
const borderColours = ['Agent', 'Status', 'Grey'] as const
const frames = ['Current', 'Corners', 'Sheen', 'Pinpoints'] as const
const cardStates = ['Disconnected', 'Offline', 'Updating'] as const
const portraitStates = [
  ...cardStates,
  'Online',
  'Status unknown',
  'Paired',
] as const
const portraitKey = (state: (typeof portraitStates)[number]) =>
  state === 'Status unknown' ? 'Awaiting' : state
const portraitControls = portraitStates.flatMap((state) => {
  const id = portraitKey(state)
  const dim = state === 'Offline' || state === 'Disconnected'
  return [
    [
      id + '-saturation',
      'Portrait colour',
      0,
      150,
      dim ? 0 : state === 'Updating' ? 70 : state === 'Paired' ? 32 : 100,
      '%',
    ],
    [id + '-opacity', 'Portrait opacity', 0, 100, 100, '%'],
    [
      id + '-brightness',
      'Portrait brightness',
      25,
      130,
      dim ? 52 : state === 'Updating' ? 90 : state === 'Paired' ? 68 : 100,
      '%',
    ],
  ] as const
})
const buttonColours = ['Agent', 'Orange', 'Grey', 'Warning', 'Danger'] as const
const buttonInks = [
  'initial',
  'var(--primary)',
  'var(--muted-foreground)',
  'var(--warn)',
  'var(--danger, var(--destructive))',
]
const backdropColours = [
  ...buttonColours,
  'Match button',
  'Match hover',
] as const
const backdropPhases = ['Resting', 'Hover'] as const
const glowOptions = ['Off', 'Warning', 'Danger'] as const
const buttonPhases = ['Button colour', 'Hover colour'] as const
const stateControls = cardStates.flatMap((state) => {
  const action =
    state === 'Disconnected'
      ? 'Power'
      : state === 'Offline'
        ? 'Error'
        : 'Update'
  return [
    [state + '-nameTone', 'Name brightness', 0, 100, 100, '%'],
    [state + '-powerSize', action + ' button size', 28, 48, 36, 'px'],
    [state + '-powerTint', action + ' icon tint', 0, 100, 0, '%'],
  ] as const
})
const sliders = [
  ['selectionWidth', 'Border thickness', 1, 4, 1.5, 'px'],
  ['selectionBrightness', 'Border brightness', 10, 80, 24, '%'],
  ['Updating-ringWidth', 'Brick thickness', 0.5, 4, 1.5, 'px'],
  ['Updating-ringInset', 'Ring inset', 0, 8, 2, 'px'],
  ['Updating-ringLight', 'Ring brightness', 0, 100, 85, '%'],
  ['Updating-ringArc', 'Trail length', 10, 100, 65, '%'],
  ['Updating-ringPeriod', 'Ring rotation time', 500, 6000, 2400, 'ms'],
  ['Disconnected-brickSize', 'Brick size', 2, 7, 4, 'px'],
  ['Disconnected-count', 'Brick count', 0, maxBricks, 24, ''],
  ['Disconnected-speed', 'Brick speed', 25, 300, 100, '%'],
  ['Disconnected-spread', 'Brick spread', 50, 140, 100, '%'],
  ['Offline-rainSpeed', 'Rain speed', 20, 300, 100, '%'],
  ['Offline-streams', 'Streams', 0, maxStreams, 11, ''],
  ['Offline-rainLength', 'Trail length', 12, 80, 36, 'px'],
  ['Offline-rainSize', 'Brick size', 2, 5, 3, 'px'],
  ['Offline-rainBrightness', 'Rain brightness', 0, 100, 76, '%'],
  ['Offline-rainTint', 'Danger tint', 0, 100, 65, '%'],
  ['Offline-glowRest', 'Resting brightness', 0, 100, 10, '%'],
  ['Offline-glowRestRadius', 'Resting radius', 20, 240, 105, 'px'],
  ['Offline-glowHover', 'Hover brightness', 0, 100, 18, '%'],
  ['Offline-glowHoverRadius', 'Hover radius', 20, 240, 105, 'px'],
  ...portraitControls,
  ...stateControls,
  ['Updating-feedSize', 'Step text size', 10, 16, 12, 'px'],
  ['Updating-feedWeight', 'Step weight', 400, 600, 400, ''],
  ['Updating-feedTone', 'Step brightness', 0, 100, 25, '%'],
  ['contrast', 'Light mode contrast boost', 0, 100, 100, '%'],
  ['size', 'Name size', 12, 26, 22, 'px'],
  ['weight', 'Name weight', 400, 700, 600, ''],
  ['dot', 'Dot size', 1, 4, 1.5, 'px'],
  ['pitch', 'Dot spacing', 4, 14, 11, 'px'],
  ['boost', 'Dot brightness', 100, 600, 340, '%'],
  ['lift', 'Hover lift', 0, 30, 12, 'px'],
  ['speed', 'Lift duration', 100, 800, 640, 'ms'],
  ['delay', 'Open delay', 0, 500, 100, 'ms'],
  ['idle', 'Resting glow', 0, 40, 2, '%'],
  ['active', 'Hover glow', 0, 50, 0, '%'],
  ['wave', 'Ripple strength', 0, 25, 0, '%'],
  ['bpm', 'Heartbeat', 45, 95, 45, 'bpm'],
  ['gap', 'Pulse gap', 120, 1200, 710, 'ms'],
  ['rest', 'Extra rest', 0, 3000, 1030, 'ms'],
  ['variation', 'Timing variation', 0, 100, 50, '%'],
  ['breath', 'Breathing strength', 0, 40, 10, '%'],
  ['rate', 'Breaths per minute', 4, 30, 12, ''],
  ['spread', 'Breathing radius', 55, 160, 105, 'px'],
  ['radius', 'Pointer radius', 10, 120, 101, 'px'],
  ['edge', 'Edge fade', 0, 100, 80, '%'],
  ['warp', 'Distortion strength', 0, 100, 5, '%'],
  ['trail', 'Trail length', 0, 180, 142, 'px'],
  ['settle', 'Settle time', 0, 1800, 520, 'ms'],
  ['dimming', 'Glow strength', 0, 100, 3, '%'],
] as const
const key = 'agents.gallery.tuning.v1'
const defaultsKey = key + '.defaults'
const flows = ['Glass', 'Bubble', 'Nebula']
type Values = Record<string, number>
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
const locked: Values = {
  font: 9,
  grid: 3,
  flow: 1,
  selection: 1,
  ambient: 1,
  breathing: 0,
  ripple: 0,
  pointer: 0,
  reveal: 1,
  distort: 1,
  trailOnly: 1,
  linked: 0,
}
const compactStates = ['Online', 'Status unknown', ...cardStates] as const
const galleryDefaults: Values = {
  ...locked,
  frame: 3,
  statusBorder: 2,
  hoverBorder: 1,
  selectionColour: 1,
  selectionWidth: 1.25,
  contrast: 100,
  'Disconnected-bricks': 0,
  'Offline-dots': 1,
  'Offline-streams': 8,
  'Offline-rainLength': 24,
  'Offline-rainTint': 100,
}
for (const state of compactStates) {
  const id = portraitKey(state)
  const circle = cardStates.some((s) => s === state)
    ? '-matchedCircle'
    : '-circle'
  galleryDefaults[id + '-fullColour'] = 1
  galleryDefaults[id + '-haloResting'] = 0
  galleryDefaults[id + '-haloHover'] = 5
  for (const phase of backdropPhases)
    galleryDefaults[id + circle + phase + 'Opacity'] = 0
}
const statusKey = key + '.status.v2'
const savedStatusKey = statusKey + '.defaults'
function statusOnly(settings: Values) {
  return Object.fromEntries(
    Object.entries(settings).filter(
      ([id]) =>
        id === 'hoverBorder' ||
        id === 'selectionColour' ||
        id === 'contrast' ||
        id === 'frame' ||
        id === 'statusBorder' ||
        id === 'selectionWidth' ||
        id === 'selectionBrightness' ||
        id === 'traceFade' ||
        id === 'traceGap' ||
        portraitStates.some((state) => id.startsWith(portraitKey(state) + '-'))
    )
  )
}
const markerKey = key + '.primary'
const icons = [Star, CornerUpLeft, Tags, Ribbon, Bookmark, Crown]
function read(storageKey = key): Values {
  try {
    return {
      ...locked,
      ...JSON.parse(localStorage.getItem(storageKey) || '{}'),
    }
  } catch {
    return locked
  }
}

export function GalleryStudio({ children }: { children: ReactNode }) {
  const search = useRouterState({ select: (state) => state.location.searchStr })
  const mode = local && new URLSearchParams(search).get('gallery')
  const studio = mode === 'studio'
  return (
    <GallerySettings
      key={String(studio)}
      studio={studio}
      tools={studio || mode === 'tune'}
    >
      {children}
    </GallerySettings>
  )
}

function GallerySettings({
  studio,
  tools,
  children,
}: {
  studio: boolean
  tools: boolean
  children: ReactNode
}) {
  const { resolvedMode, setMode } = useTheme()
  const [tab, setTab] =
    useState<(typeof portraitStates)[number]>('Disconnected')
  const portraitIds = portraitControls
    .map(([id]) => id)
    .filter((id) => id.startsWith(portraitKey(tab) + '-'))
  const tabKey = portraitKey(tab)
  const [editing, setEditing] = useState<string | null>(null)
  const hasActions = cardStates.some((state) => state === tab)
  const [values, setValues] = useState(() =>
    studio
      ? read()
      : local
        ? {
            ...galleryDefaults,
            ...statusOnly(read(savedStatusKey)),
            ...statusOnly(read(statusKey)),
          }
        : galleryDefaults
  )
  const [message, notify] = useState('')
  const [fallback, setFallback] = useState('')
  const [glowPreview, setGlowPreview] = useState<'Auto' | 'Resting' | 'Hover'>(
    'Auto'
  )
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState(false)
  const [marker, setMarker] = useState(() => {
    try {
      return studio
        ? (markers.find((m) => m === localStorage.getItem(markerKey)) ??
            ('Corner trace' as const))
        : ('Corner trace' as const)
    } catch {
      return 'Corner trace' as const
    }
  })
  const update = (next: Values) => {
    notify('')
    setFallback('')
    setValues(next)
    try {
      localStorage.setItem(studio ? key : statusKey, JSON.stringify(next))
    } catch {
      /* Storage is optional. */
    }
  }
  const style: Record<string, string> = {}
  const frame = frames[values.frame] ? values.frame : 0
  const traceFade = +(values.traceFade === 1)
  const traceGap = Math.min(24, Math.max(0, values.traceGap ?? 8))
  style['--trace-gap'] = traceGap + 'px'
  // Keep the original toggle's saved 0/1 choices.
  const borderMode = borderColours[values.statusBorder] ?? 'Agent'
  const disconnectedBricks = values['Disconnected-bricks'] !== 0
  const snapshot: Values = {
    'Disconnected-bricks': +disconnectedBricks,
    frame,
    traceFade,
    traceGap,
    statusBorder: borderColours.indexOf(borderMode),
    hoverBorder: +(values.hoverBorder === 1),
    selectionColour: +(values.selectionColour === 1),
  }
  const controls = sliders.map(([id, label, min, max, initial, unit]) => {
    const previous =
      id === 'Offline-glowRestRadius' || id === 'Offline-glowHoverRadius'
        ? values['Offline-glowRadius']
        : id === 'Disconnected-speed'
          ? Math.round(230000 / values['Disconnected-fadeTime'])
          : undefined
    const raw = values[id] ?? previous ?? initial
    const value = Math.min(
      max,
      Math.max(min, Number.isFinite(raw) ? raw : initial)
    )
    const previewGlow = id.startsWith('Offline-glowRest')
      ? () => setGlowPreview('Resting')
      : id.startsWith('Offline-glowHover')
        ? () => setGlowPreview('Hover')
        : undefined
    snapshot[id] = value
    const display = String(value)
    if (id === 'bpm') style['--gallery-period'] = 60000 / value + 'ms'
    else if (id === 'rate')
      style['--gallery-breath-period'] = 60000 / value + 'ms'
    else style['--gallery-' + id] = display + unit
    return (
      <label
        key={id}
        className='grid grid-cols-[1fr_auto] items-center gap-y-1 text-sm'
      >
        {label}
        <span className='text-xs text-muted-foreground tabular-nums'>
          {display} {unit}
        </span>
        <input
          aria-label={label}
          className='col-span-2 h-4 w-full cursor-pointer accent-primary'
          type='range'
          min={min}
          max={max}
          step={
            id === 'weight' || id === 'Updating-feedWeight'
              ? 100
              : id === 'dot' ||
                  id === 'selectionWidth' ||
                  id === 'Updating-ringWidth'
                ? 0.25
                : id === 'boost'
                  ? 10
                  : id === 'delay'
                    ? 5
                    : unit === 'ms'
                      ? 10
                      : 1
          }
          value={value}
          aria-valuetext={display + unit}
          onFocus={previewGlow}
          onPointerDown={previewGlow}
          onChange={(e) => {
            previewGlow?.()
            update({ ...values, [id]: e.target.valueAsNumber })
          }}
        />
      </label>
    )
  })
  style['--brick-spacing'] = 6 + snapshot['Updating-ringArc'] * 0.08 + 'deg'
  style['--rain-period'] = 440000 / snapshot['Offline-rainSpeed'] + 'ms'
  style['--brick-spread'] = String(snapshot['Disconnected-spread'] / 100)
  style['--brick-time'] = 230000 / snapshot['Disconnected-speed'] + 'ms'
  const font = fonts.find((item) => item.id === values.font) ?? fonts[0]
  const feedFont =
    fonts.find((item) => item.id === values['Updating-feedFont']) ?? fonts[0]
  useEffect(() => loadTypefaceStylesheet(feedFont.face), [feedFont])
  snapshot['Updating-feedFont'] = feedFont.id
  style['--feed-font'] = '"' + feedFont.name + '", var(--font-body)'
  const grid = grids[values.grid] ? values.grid : 0
  const dotted = grid === 3 || grid === (resolvedMode === 'light' ? 1 : 2)
  useEffect(() => loadTypefaceStylesheet(font.face), [font])
  style['--gallery-name'] = '"' + font.name + '", var(--font-body)'
  const contrast = resolvedMode === 'light' ? snapshot.contrast / 100 : 0
  style['--gallery-depth'] = String(contrast)
  const gain = 1 + contrast * 0.65
  for (const id of ['idle', 'active', 'wave', 'breath']) {
    style['--gallery-' + id] = Math.min(100, snapshot[id] * gain) + '%'
  }
  style['--gallery-reveal-opacity'] =
    Math.min(100, snapshot.boost * 0.18 * (1 + contrast * 0.65)) + '%'
  style['--gallery-dimming'] =
    Math.min(100, snapshot.dimming * (1 + contrast * 0.65)) + '%'
  const ripple = values.ripple === 1
  const breathing = values.breathing !== 0
  const reveal = values.reveal === 1
  const offlineDots = values['Offline-dots'] === 1
  snapshot['Offline-dots'] = +offlineDots
  snapshot['Offline-pinButton'] = +(values['Offline-pinButton'] === 1)
  snapshot['Offline-dangerBorder'] = +(values['Offline-dangerBorder'] === 1)
  snapshot['Offline-brokenBorder'] = +(values['Offline-brokenBorder'] === 1)
  const distort = values.distort === 1
  const pointer = values.pointer === 1
  const selection = values.selection !== 0
  const ambient = values.ambient !== 0
  const trailOnly = values.trailOnly !== 0
  const linked = values.linked === 1
  const flow = flows[values.flow] ? values.flow : 2
  if (linked) style['--gallery-dimming'] = 'var(--gallery-active)'
  Object.assign(snapshot, {
    'Updating-ring': +(values['Updating-ring'] !== 0),
    selection: +selection,
    ambient: +ambient,
    font: font.id,
    grid,
    lastGrid: grid || values.lastGrid || 3,
    flow,
    linked: +linked,
    reveal: +reveal,
    distort: +distort,
    trailOnly: +trailOnly,
    ripple: +ripple,
    breathing: +breathing,
    pointer: +pointer,
    dark: +(resolvedMode === 'dark'),
  })
  for (const state of cardStates) {
    const lift = state + '-lift'
    const liftKey = state === 'Updating' ? 'Updating-buttonLift' : lift
    snapshot[liftKey] = +(values[liftKey] !== 0)
    style['--gallery-' + lift] = snapshot[liftKey]
      ? '0px'
      : 'var(--gallery-lift,12px)'

    for (const phase of ['base', 'hover']) {
      const id = state + '-' + phase
      const index = buttonColours[values[id]] ? values[id] : 0
      snapshot[id] = index
      // Resolve the agent colour on the card, where its portrait palette is defined.
      style['--gallery-' + id] = buttonInks[index]
    }
  }
  const backgroundKey = (
    state: (typeof portraitStates)[number],
    phase: string
  ) => {
    const id = portraitKey(state)
    const matched =
      cardStates.some((s) => s === state) && values[id + '-matchOnline'] !== 0
    return id + (matched ? '-matchedCircle' : '-circle') + phase
  }
  for (const state of portraitStates) {
    const id = portraitKey(state)
    const healthy = state === 'Online' || state === 'Status unknown'
    for (const phase of backdropPhases) {
      const key = backgroundKey(state, phase)
      const cssKey = '--gallery-' + id + '-circle' + phase
      const matched = key !== id + '-circle' + phase
      const colour =
        values[key] ??
        (matched
          ? state === 'Offline'
            ? 4
            : state === 'Updating'
              ? 0
              : 2
          : healthy
            ? 0
            : 2)
      const choice = backdropColours[colour] ? colour : 0
      const ink =
        choice === 5
          ? snapshot[id + '-base']
          : choice === 6
            ? snapshot[id + '-hover']
            : choice
      const opacity =
        values[key + 'Opacity'] ??
        (matched
          ? (values['Online-circle' + phase + 'Opacity'] ??
            values['Online-backdrop'] ??
            (phase === 'Resting' ? 6 : 22))
          : values[id + '-backdrop']) ??
        (healthy
          ? phase === 'Resting'
            ? 6
            : 22
          : state === 'Paired'
            ? 100
            : 0)
      snapshot[key] = choice
      snapshot[key + 'Opacity'] = Math.min(100, Math.max(0, opacity))
      // Preserve the original solid portrait surface at the locked settings.
      if (
        healthy &&
        choice === 0 &&
        (!studio || opacity === (phase === 'Resting' ? 6 : 22))
      )
        style[cssKey + 'Base'] = 'var(--card)'
      style[cssKey] = buttonInks[ink] ?? 'initial'
      style[cssKey + 'Opacity'] = snapshot[key + 'Opacity'] + '%'
    }
  }
  const glow = glowOptions[values['Offline-glow']] ? values['Offline-glow'] : 0
  if (!studio)
    for (const state of compactStates) {
      const id = portraitKey(state)
      const colour = values[id + '-fullColour'] ?? 1
      snapshot[id + '-fullColour'] = colour
      style['--gallery-' + id + '-saturation'] = colour ? '100%' : '0%'
      style['--gallery-' + id + '-brightness'] = colour ? '100%' : '52%'
      for (const phase of backdropPhases) {
        const k = id + '-halo' + phase
        snapshot[k] = Math.min(100, Math.max(0, values[k] ?? 9))
        style['--gallery-' + k] = snapshot[k] + '%'
      }
      // Preview both light layers together while a slider is being adjusted.
      if (open && state === tab && editing) {
        const other = editing === 'Resting' ? 'Hover' : 'Resting'
        for (const [part, suffix] of [
          ['halo', ''],
          ['circle', 'Opacity'],
        ]) {
          const prefix = '--gallery-' + id + '-' + part
          style[prefix + other + suffix] = style[prefix + editing + suffix]
        }
      }
    }
  for (const state of cardStates) {
    const id = state + '-matchOnline'
    snapshot[id] = +(values[id] !== 0)
  }
  const matchOnline = !!snapshot[tab + '-matchOnline']
  const previewingGlow =
    !matchOnline &&
    open &&
    tab === 'Offline' &&
    glow !== 0 &&
    glowPreview !== 'Auto'
  if (previewingGlow) {
    // Preview only the light. Keep the selected portrait and its animation intact.
    const source = glowPreview === 'Resting' ? 'Hover' : 'Rest'
    const target = glowPreview === 'Resting' ? 'Rest' : 'Hover'
    for (const suffix of ['', 'Radius']) {
      style['--gallery-Offline-glow' + source + suffix] =
        style['--gallery-Offline-glow' + target + suffix]
    }
  }
  snapshot['Offline-glow'] = glow
  style['--offline-ink'] = glow ? buttonInks[glow + 2] : 'transparent'
  function save() {
    try {
      localStorage.setItem(defaultsKey, JSON.stringify(snapshot))
      notify('Defaults saved in this browser')
    } catch {
      notify('Could not save defaults')
    }
  }
  function restore() {
    const saved = read(defaultsKey)
    update(saved)
    if (saved.dark !== undefined) setMode(saved.dark ? 'dark' : 'light')
    notify(
      saved.dark === undefined
        ? 'Original defaults restored'
        : 'Saved defaults restored'
    )
  }
  async function copy() {
    const text = [
      'Gallery · ' + resolvedMode,
      'Card border · ' + frames[frame] + ' · ' + borderMode,
      'Primary trace · ' +
        (traceFade ? 'Fade through · ' + traceGap + 'px' : 'Smooth blend'),
      'Name font ' + font.name,
      'Pinpoint grid ' + grids[grid],
      'Profile accent ' + (selection ? 'agent colour' : 'theme'),
      'Ambient glow ' + (ambient ? 'on' : 'off'),
      'Reveal dots on hover ' +
        (reveal ? 'on' : 'off') +
        ', distortion ' +
        (distort ? 'on' : 'off'),
      'Ripple ' +
        (ripple ? 'on' : 'off') +
        ', breathing ' +
        (breathing ? 'on' : 'off') +
        ', pointer glow ' +
        (pointer ? 'on' : 'off'),
      trailOnly ? 'Trail only' : 'Pointer and trail',
      flows[flow] + (linked ? ' · matches hover glow' : ''),
      'Offline glow ' + glowOptions[glow],
      ...portraitStates.flatMap((state) =>
        backdropPhases.map((phase) => {
          const id = backgroundKey(state, phase)
          return (
            state +
            ' background ' +
            phase +
            ' ' +
            backdropColours[snapshot[id]] +
            ' ' +
            snapshot[id + 'Opacity'] +
            '%'
          )
        })
      ),
      ...cardStates.map(
        (state) =>
          state +
          ' button ' +
          buttonColours[snapshot[state + '-base']] +
          ', hover ' +
          buttonColours[snapshot[state + '-hover']]
      ),
      ...sliders.map(
        ([id, label, , , , unit]) =>
          label +
          ' ' +
          snapshot[id] +
          unit +
          (id === 'dimming' && linked ? ' (unlinked)' : '')
      ),
    ].join('\n')
    try {
      await navigator.clipboard.writeText(text)
      notify('Settings copied')
    } catch {
      setFallback(text)
      notify('Select and copy below')
    }
  }
  const toggle = (
    label: string,
    checked: boolean,
    change: (value: boolean) => void
  ) => (
    <label className='flex items-center justify-between gap-2 text-sm font-medium'>
      {label}
      <Switch aria-label={label} checked={checked} onCheckedChange={change} />
    </label>
  )
  const group = (label: string, keys: string[], extra?: ReactNode) => (
    <details className='border-t pt-3'>
      <summary className='cursor-pointer text-sm font-medium'>{label}</summary>
      <div className='mt-3 grid gap-3'>
        {extra}
        {controls.filter((c) => keys.includes(String(c.key)))}
      </div>
    </details>
  )
  return (
    <div
      data-hover-border={!!snapshot.hoverBorder}
      data-selection-colour={!!snapshot.selectionColour}
      data-border-colour={borderMode}
      data-frame={
        borderMode !== 'Agent' && frames[frame] === 'Current'
          ? 'Pinpoints'
          : frames[frame]
      }
      data-trace-fade={!!traceFade}
      data-update-ring={values['Updating-ring'] !== 0}
      data-ambient={ambient}
      data-pinpoints={dotted}
      data-reveal={reveal}
      data-offline-dots={offlineDots}
      data-offline-pinned={!!snapshot['Offline-pinButton']}
      data-danger-border={
        borderMode === 'Agent' && !!snapshot['Offline-dangerBorder']
      }
      data-broken-border={!!snapshot['Offline-brokenBorder']}
      data-distort={distort}
      data-flow={flows[flow]}
      data-trail-only={trailOnly}
      data-ripple={ripple}
      data-breathing={breathing}
      data-pointer-glow={pointer}
      style={style as CSSProperties}
      data-match-online={cardStates
        .filter((state) => snapshot[state + '-matchOnline'])
        .join(' ')}
      data-glow-preview={previewingGlow ? glowPreview : undefined}
      data-preview-hover={(open && preview) || undefined}
    >
      <AgentSelection.Provider value={selection}>
        <PrimaryMarker.Provider value={marker}>
          <DisconnectedBricks.Provider
            value={disconnectedBricks ? snapshot['Disconnected-count'] : 0}
          >
            <OfflineStreams.Provider value={snapshot['Offline-streams']}>
              {children}
            </OfflineStreams.Provider>
          </DisconnectedBricks.Provider>
        </PrimaryMarker.Provider>
      </AgentSelection.Provider>
      {tools && (
        <div
          className='fixed right-5 bottom-5 z-40'
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false)
          }}
        >
          {open ? (
            <section
              aria-label='Gallery tuning'
              className='grid max-h-[min(88dvh,790px)] w-[min(18rem,calc(100vw-40px))] gap-3 overflow-y-auto rounded-2xl border bg-popover p-5 text-popover-foreground shadow-xl max-sm:max-h-[48dvh]'
            >
              <div className='flex items-center justify-between'>
                <strong className='font-semibold'>Gallery tuning</strong>
                <button
                  aria-label='Close tuning'
                  className='rounded-md p-1 hover:bg-accent'
                  onClick={() => setOpen(false)}
                >
                  <X size={16} />
                </button>
              </div>
              {studio && (
                <>
                  {' '}
                  <div className='grid gap-2 border-b pb-3'>
                    {toggle('Dark mode', resolvedMode === 'dark', (dark) =>
                      setMode(dark ? 'dark' : 'light')
                    )}
                    {controls.find((control) => control.key === 'contrast')}
                    <fieldset>
                      <legend className='mb-1.5 text-sm font-medium'>
                        Inner border colour
                      </legend>
                      <div className='grid grid-cols-3 gap-1 rounded-xl bg-muted p-1'>
                        {borderColours.map((colour, index) => (
                          <button
                            key={colour}
                            type='button'
                            className='rounded-lg py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm'
                            aria-pressed={colour === borderMode}
                            onClick={() =>
                              update({ ...values, statusBorder: index })
                            }
                          >
                            {colour}
                          </button>
                        ))}
                      </div>
                    </fieldset>
                  </div>
                  {studio && (
                    <>
                      <fieldset className='grid grid-cols-2 gap-1.5 border-b pb-3'>
                        <legend className='mb-2 text-sm font-medium'>
                          Card borders
                        </legend>
                        {frames.map((label, i) => (
                          <button
                            type='button'
                            key={label}
                            aria-pressed={i === frame}
                            onClick={() => update({ ...values, frame: i })}
                            className='flex items-center gap-2 rounded-lg border px-2 py-2 text-xs hover:bg-accent aria-pressed:border-primary/70 aria-pressed:bg-primary/5'
                          >
                            <span aria-hidden data-frame={label}>
                              <span className='frame-sample' />
                            </span>
                            {label}
                          </button>
                        ))}
                      </fieldset>
                      <fieldset className='grid gap-2 border-b pb-3'>
                        <legend className='mb-2 text-sm font-medium'>
                          Selection border
                        </legend>
                        {controls.filter(
                          (c) =>
                            c.key === 'selectionWidth' ||
                            c.key === 'selectionBrightness'
                        )}
                      </fieldset>
                      {frames[frame] === 'Pinpoints' &&
                        marker === 'Corner trace' && (
                          <fieldset className='grid gap-2 border-b pb-3'>
                            <legend className='mb-2 text-sm font-medium'>
                              Primary corner
                            </legend>
                            <div className='flex gap-1 rounded-xl bg-muted/20 p-1'>
                              {['Smooth blend', 'Fade through'].map(
                                (label, i) => (
                                  <button
                                    key={label}
                                    type='button'
                                    aria-pressed={traceFade === i}
                                    onClick={() =>
                                      update({ ...values, traceFade: i })
                                    }
                                    className='flex-1 rounded-lg py-2 text-xs font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm'
                                  >
                                    {label}
                                  </button>
                                )
                              )}
                            </div>
                            {!!traceFade && (
                              <label className='grid gap-1 text-sm'>
                                <span className='flex justify-between'>
                                  Fade gap
                                  <span className='text-xs text-muted-foreground'>
                                    {traceGap} px
                                  </span>
                                </span>
                                <input
                                  aria-label='Fade gap'
                                  type='range'
                                  className='w-full accent-primary'
                                  min={0}
                                  max={24}
                                  value={traceGap}
                                  onChange={(e) =>
                                    update({
                                      ...values,
                                      traceGap: e.target.valueAsNumber,
                                    })
                                  }
                                />
                              </label>
                            )}
                          </fieldset>
                        )}
                    </>
                  )}
                </>
              )}
              {!studio && (
                <fieldset className='grid gap-2 border-b pb-3'>
                  <legend className='mb-2 text-xs text-muted-foreground'>
                    All cards
                  </legend>
                  {toggle('Light mode', resolvedMode === 'light', (light) =>
                    setMode(light ? 'light' : 'dark')
                  )}
                  {controls.find((control) => control.key === 'contrast')}
                  {toggle(
                    'Agent colour on hover',
                    !!snapshot.hoverBorder,
                    (on) => update({ ...values, hoverBorder: +on })
                  )}
                  {toggle(
                    'Agent colour on selection',
                    !!snapshot.selectionColour,
                    (on) => update({ ...values, selectionColour: +on })
                  )}
                  {controls.find((c) => c.key === 'selectionWidth')}
                </fieldset>
              )}
              <div
                role='group'
                aria-label='Agent status'
                className={
                  studio
                    ? 'grid grid-cols-[1.4fr_1fr_1.1fr] rounded-xl bg-muted/20 p-1'
                    : 'grid grid-cols-12 gap-1 rounded-xl bg-muted/30 p-1'
                }
              >
                {(studio ? portraitStates : compactStates).map((state, i) => (
                  <button
                    type='button'
                    key={state}
                    style={
                      studio
                        ? undefined
                        : {
                            gridColumn:
                              i < 2
                                ? 'span 6'
                                : i === 2
                                  ? 'span 5'
                                  : i === 3
                                    ? 'span 3'
                                    : 'span 4',
                          }
                    }
                    aria-pressed={tab === state}
                    onClick={() => {
                      setGlowPreview('Auto')
                      setTab(state)
                      notify('')
                    }}
                    className='flex-1 rounded-lg px-1.5 py-2 text-xs font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm'
                  >
                    {state}
                  </button>
                ))}
              </div>
              {studio && (
                <>
                  {' '}
                  <details className='border-b pb-3'>
                    <summary className='cursor-pointer text-sm font-medium'>
                      Portrait background
                    </summary>
                    <div className='mt-3 grid gap-3'>
                      {backdropPhases.map((phase) => {
                        const id = backgroundKey(tab, phase)
                        const amount = id + 'Opacity'
                        const selected = snapshot[id]
                        const linked =
                          selected === 5
                            ? 'base'
                            : selected === 6
                              ? 'hover'
                              : null
                        return (
                          <div key={id} className='grid gap-1.5'>
                            <label className='flex items-center justify-between gap-2 text-sm'>
                              {phase}
                              <select
                                aria-label={phase + ' background colour'}
                                value={selected}
                                className='max-w-[68%] rounded-lg border bg-popover px-2 py-1.5 text-xs'
                                onChange={(e) =>
                                  update({
                                    ...values,
                                    [id]: Number(e.target.value),
                                    [amount]:
                                      snapshot[amount] ||
                                      (phase === 'Resting' ? 12 : 22),
                                  })
                                }
                              >
                                {backdropColours.map(
                                  (name, i) =>
                                    (i < 3 ||
                                      (i < 5
                                        ? tab === 'Offline'
                                        : hasActions)) && (
                                      <option key={name} value={i}>
                                        {name}
                                      </option>
                                    )
                                )}
                              </select>
                            </label>
                            <label className='grid gap-1 text-xs text-muted-foreground'>
                              <span className='flex justify-between'>
                                <span>
                                  {linked
                                    ? buttonColours[
                                        snapshot[tab + '-' + linked]
                                      ] + ' · '
                                    : ''}
                                  Opacity
                                </span>
                                {snapshot[amount]}%
                              </span>
                              <input
                                type='range'
                                aria-label={phase + ' background opacity'}
                                min={0}
                                max={100}
                                value={snapshot[amount]}
                                className='w-full cursor-pointer accent-primary'
                                onChange={(e) =>
                                  update({
                                    ...values,
                                    [amount]: e.target.valueAsNumber,
                                  })
                                }
                              />
                            </label>
                          </div>
                        )
                      })}
                    </div>
                  </details>
                  {tab === 'Offline' && (
                    <>
                      {toggle(
                        'Always show offline button',
                        !!snapshot['Offline-pinButton'],
                        (on) => update({ ...values, 'Offline-pinButton': +on })
                      )}
                      {borderMode === 'Agent' &&
                        toggle(
                          'Danger inner border',
                          !!snapshot['Offline-dangerBorder'],
                          (on) =>
                            update({ ...values, 'Offline-dangerBorder': +on })
                        )}
                      {toggle(
                        'Broken data lines',
                        !!snapshot['Offline-brokenBorder'],
                        (on) =>
                          update({ ...values, 'Offline-brokenBorder': +on })
                      )}
                    </>
                  )}
                  {tab === 'Offline' &&
                    reveal &&
                    toggle('Reveal dots on hover', offlineDots, (on) =>
                      update({ ...values, 'Offline-dots': +on })
                    )}
                </>
              )}
              {!studio ? (
                <>
                  {toggle(
                    'Full colour portrait',
                    !!snapshot[tabKey + '-fullColour'],
                    (on) => update({ ...values, [tabKey + '-fullColour']: +on })
                  )}
                  {backdropPhases.map((phase) => (
                    <fieldset key={phase} className='grid gap-2'>
                      <legend className='mb-1 text-xs font-medium text-muted-foreground'>
                        {phase}
                      </legend>
                      {[
                        [tabKey + '-halo' + phase, 'Glow brightness'],
                        [
                          backgroundKey(tab, phase) + 'Opacity',
                          'Background opacity',
                        ],
                      ].map(([id, label]) => (
                        <label key={id} className='grid gap-1 text-sm'>
                          <span className='flex justify-between'>
                            {label}
                            <span className='text-xs text-muted-foreground tabular-nums'>
                              {snapshot[id]}%
                            </span>
                          </span>
                          <input
                            type='range'
                            aria-label={phase + ' ' + label.toLowerCase()}
                            min={0}
                            max={100}
                            value={snapshot[id]}
                            className='h-4 w-full cursor-pointer accent-primary'
                            onPointerDown={() => setEditing(phase)}
                            onPointerUp={() => setEditing(null)}
                            onPointerCancel={() => setEditing(null)}
                            onKeyDown={() => setEditing(phase)}
                            onKeyUp={() => setEditing(null)}
                            onBlur={() => setEditing(null)}
                            onChange={(e) =>
                              update({
                                ...values,
                                [id]: e.target.valueAsNumber,
                              })
                            }
                          />
                        </label>
                      ))}
                    </fieldset>
                  ))}
                </>
              ) : (
                <>
                  {hasActions && (
                    <>
                      {toggle('Match online lighting', matchOnline, (on) => {
                        setGlowPreview('Auto')
                        update({ ...values, [tab + '-matchOnline']: +on })
                      })}
                      {matchOnline && (
                        <p className='text-xs text-muted-foreground'>
                          Uses the online glow in{' '}
                          {tab === 'Offline'
                            ? 'danger red'
                            : tab === 'Disconnected'
                              ? 'grey'
                              : 'the agent’s colour'}{' '}
                          at rest and on hover.
                        </p>
                      )}
                    </>
                  )}
                  <fieldset className='grid gap-2 border-b pb-3'>
                    <legend className='mb-2 text-sm font-medium'>
                      Portrait
                    </legend>
                    {controls.filter((c) =>
                      portraitIds.includes(String(c.key))
                    )}
                  </fieldset>
                  {hasActions &&
                    toggle(
                      'Lift on hover',
                      snapshot[
                        tab + (tab === 'Updating' ? '-buttonLift' : '-lift')
                      ] === 1,
                      (on) =>
                        update({
                          ...values,
                          [tab +
                          (tab === 'Updating' ? '-buttonLift' : '-lift')]: +on,
                        })
                    )}
                  {hasActions &&
                    buttonPhases.map((label, i) => {
                      const id = tab + (i === 0 ? '-base' : '-hover')
                      return (
                        <div
                          key={id}
                          role='group'
                          aria-label={label}
                          className='grid gap-1.5'
                        >
                          <span className='text-sm font-medium'>{label}</span>
                          <div className='grid grid-cols-3 gap-1.5'>
                            {buttonColours
                              .slice(0, tab === 'Offline' ? 5 : 3)
                              .map((name, index) => (
                                <button
                                  type='button'
                                  key={name}
                                  aria-pressed={snapshot[id] === index}
                                  onClick={() =>
                                    update({ ...values, [id]: index })
                                  }
                                  className='flex items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-medium hover:bg-accent aria-pressed:border-primary/70 aria-pressed:bg-primary/5'
                                >
                                  <span
                                    aria-hidden
                                    className='size-2.5 rounded-full'
                                    style={{
                                      background:
                                        index === 0
                                          ? 'conic-gradient(#4a7dfc,#3f9d63,#f4b840,#4a7dfc)'
                                          : buttonInks[index],
                                    }}
                                  />
                                  {name}
                                </button>
                              ))}
                          </div>
                        </div>
                      )
                    })}
                  {tab === 'Offline' && !matchOnline && (
                    <>
                      <div
                        role='group'
                        aria-label='Offline glow'
                        className='grid gap-1.5 border-t pt-3'
                      >
                        <span className='text-sm font-medium'>
                          Offline glow
                        </span>
                        <div className='grid grid-cols-3 gap-1.5'>
                          {glowOptions.map((label, index) => (
                            <button
                              type='button'
                              key={label}
                              aria-pressed={glow === index}
                              onClick={() => {
                                if (!index) setGlowPreview('Auto')
                                update({ ...values, 'Offline-glow': index })
                              }}
                              className='flex items-center justify-center gap-1 rounded-lg border py-2 text-xs font-medium hover:bg-accent aria-pressed:border-primary/70 aria-pressed:bg-primary/5'
                            >
                              {index > 0 && (
                                <span
                                  aria-hidden
                                  className='size-2.5 rounded-full'
                                  style={{ background: buttonInks[index + 2] }}
                                />
                              )}
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                      {glow !== 0 && (
                        <fieldset>
                          <legend className='mb-1.5 text-sm font-medium'>
                            Glow preview
                          </legend>
                          <div className='grid grid-cols-3 gap-1 rounded-xl bg-muted p-1'>
                            {(['Auto', 'Resting', 'Hover'] as const).map(
                              (phase) => (
                                <button
                                  type='button'
                                  key={phase}
                                  aria-pressed={glowPreview === phase}
                                  onClick={() => setGlowPreview(phase)}
                                  className='rounded-lg py-1.5 text-xs font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm'
                                >
                                  {phase}
                                </button>
                              )
                            )}
                          </div>
                          <p className='mt-1.5 text-xs text-muted-foreground'>
                            Sliders preview each state. Auto uses the hover glow
                            on selected cards.
                          </p>
                        </fieldset>
                      )}
                      {glow !== 0 &&
                        controls.filter((c) =>
                          String(c.key).startsWith('Offline-glow')
                        )}
                    </>
                  )}
                  {tab === 'Updating' ? (
                    <>
                      <label className='grid gap-1 text-sm'>
                        Step font
                        <select
                          className='w-full rounded-lg border bg-popover px-2 py-2'
                          value={feedFont.id}
                          onChange={(e) =>
                            update({
                              ...values,
                              'Updating-feedFont': Number(e.target.value),
                            })
                          }
                        >
                          {fonts.map(({ id, name }) => (
                            <option key={id} value={id}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {controls.filter((c) =>
                        String(c.key).startsWith('Updating-feed')
                      )}
                      {toggle(
                        'Portrait ring',
                        values['Updating-ring'] !== 0,
                        (on) => update({ ...values, 'Updating-ring': +on })
                      )}
                      {group(
                        'Ring settings',
                        sliders
                          .map(([id]) => id)
                          .filter((id) => id.startsWith('Updating-ring'))
                      )}
                      {group('Update button', [
                        'Updating-powerSize',
                        'Updating-powerTint',
                      ])}
                      {controls.filter((c) => c.key === 'Updating-nameTone')}
                    </>
                  ) : (
                    controls.filter(
                      (c) =>
                        String(c.key).startsWith(tab + '-') &&
                        !portraitIds.includes(String(c.key)) &&
                        !String(c.key).startsWith('Offline-glow')
                    )
                  )}
                </>
              )}
              {!studio && (
                <div className='sticky -bottom-5 grid gap-2 border-t bg-popover py-3 text-xs'>
                  <div className='flex items-center justify-between'>
                    <button
                      className='rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground'
                      onClick={() => {
                        try {
                          localStorage.setItem(
                            savedStatusKey,
                            JSON.stringify(statusOnly(snapshot))
                          )
                          notify('Defaults saved in this browser')
                        } catch {
                          notify('Could not save defaults')
                        }
                      }}
                    >
                      Save defaults
                    </button>
                    <button
                      className='font-medium hover:underline'
                      onClick={() => {
                        const saved = {
                          ...galleryDefaults,
                          ...statusOnly(read(savedStatusKey)),
                        }
                        const next = { ...values }
                        const keys = [
                          tabKey + '-fullColour',
                          ...backdropPhases.flatMap((phase) => [
                            backgroundKey(tab, phase) + 'Opacity',
                            tabKey + '-halo' + phase,
                          ]),
                        ]
                        for (const id of keys) {
                          delete next[id]
                          if (saved[id] !== undefined) next[id] = saved[id]
                        }
                        update(next)
                        notify(tab + ' defaults restored')
                      }}
                    >
                      Reset status
                    </button>
                  </div>
                  <span role='status' className='text-muted-foreground'>
                    {message || 'Saves all five statuses in this browser'}
                  </span>
                </div>
              )}
              {studio && (
                <fieldset className='grid gap-1.5'>
                  <legend className='mb-2 text-xs font-medium text-muted-foreground'>
                    Primary agent marker
                  </legend>
                  {markers.map((name, index) => {
                    const Icon = icons[index]
                    return (
                      <label
                        key={name}
                        className='flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-sm hover:bg-accent has-checked:border-primary/60 has-checked:bg-primary/5'
                      >
                        <Icon aria-hidden size={16} className='text-primary' />
                        <span className='flex-1'>{name}</span>
                        <input
                          type='radio'
                          name='primary-marker'
                          checked={marker === name}
                          className='accent-primary'
                          onChange={() => {
                            setMarker(name)
                            try {
                              localStorage.setItem(markerKey, name)
                            } catch {
                              /* Session only. */
                            }
                          }}
                        />
                      </label>
                    )
                  })}
                </fieldset>
              )}
              {studio && (
                <>
                  <label className='flex items-center gap-2 border-b pb-3 text-sm'>
                    <input
                      type='checkbox'
                      className='accent-primary'
                      checked={preview}
                      onChange={(e) => setPreview(e.target.checked)}
                    />
                    Preview hover on first card
                  </label>
                  {toggle('Use agent colour in profile', selection, (on) =>
                    update({ ...values, selection: +on })
                  )}
                  {toggle('Ambient glow', ambient, (on) =>
                    update({ ...values, ambient: +on })
                  )}
                  {toggle('Ripple', ripple, (on) =>
                    update({ ...values, ripple: Number(on) })
                  )}
                  {toggle('Breathing', breathing, (on) =>
                    update({ ...values, breathing: Number(on) })
                  )}
                  {toggle('Pointer glow', pointer, (on) =>
                    update({ ...values, pointer: Number(on) })
                  )}
                  {toggle('Dot grid', grid !== 0, (on) =>
                    update({
                      ...values,
                      grid: on ? values.lastGrid || 3 : 0,
                      lastGrid: grid || values.lastGrid || 3,
                    })
                  )}
                  {toggle('Reveal dots on hover', reveal, (on) =>
                    update({ ...values, reveal: +on })
                  )}
                  {toggle('Distort dots', distort, (on) =>
                    update({ ...values, distort: +on })
                  )}
                  {group(
                    'Agent names',
                    ['size', 'weight'],
                    <label className='grid gap-1 text-sm'>
                      Name font
                      <select
                        className='w-full rounded-lg border bg-popover px-2 py-2'
                        value={font.id}
                        onChange={(e) =>
                          update({ ...values, font: Number(e.target.value) })
                        }
                      >
                        {fonts.map(({ name, id }) => (
                          <option key={name} value={id}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {group(
                    'Pinpoint grid',
                    ['dot', 'pitch', 'boost'],
                    <label className='grid gap-1 text-sm'>
                      Show grid
                      <select
                        className='w-full rounded-lg border bg-popover px-2 py-2'
                        value={grid}
                        onChange={(e) =>
                          update({
                            ...values,
                            grid: Number(e.target.value),
                            lastGrid:
                              Number(e.target.value) ||
                              grid ||
                              values.lastGrid ||
                              3,
                          })
                        }
                      >
                        {grids.map((name, i) => (
                          <option key={name} value={i}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {group('Motion and glow', [
                    'lift',
                    'speed',
                    'delay',
                    'idle',
                    'active',
                  ])}
                  {group('Ripple timing', [
                    'wave',
                    'bpm',
                    'gap',
                    'rest',
                    'variation',
                  ])}
                  {group('Breathing settings', ['breath', 'rate', 'spread'])}
                  {group(
                    'Pointer settings',
                    [
                      'radius',
                      'edge',
                      'trail',
                      'settle',
                      'warp',
                      ...(linked ? [] : ['dimming']),
                    ],
                    <>
                      <div
                        role='group'
                        aria-label='Pointer motion'
                        className='grid grid-cols-3 gap-1 rounded-lg bg-muted p-1'
                      >
                        {flows.map((name, i) => (
                          <button
                            key={name}
                            aria-pressed={flow === i}
                            className='rounded-md py-1.5 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm'
                            onClick={() => update({ ...values, flow: i })}
                          >
                            {name}
                          </button>
                        ))}
                      </div>
                      {toggle('Trail only', trailOnly, (on) =>
                        update({ ...values, trailOnly: +on })
                      )}
                      {toggle('Match hover glow', linked, (on) =>
                        update({ ...values, linked: +on })
                      )}
                    </>
                  )}
                  <div className='sticky -bottom-5 grid grid-cols-2 gap-2 border-t bg-popover py-3 text-xs'>
                    <button
                      className='rounded-lg bg-primary py-2 font-medium text-primary-foreground'
                      onClick={save}
                    >
                      Save defaults
                    </button>
                    <button
                      className='rounded-lg border py-2 font-medium'
                      onClick={copy}
                    >
                      Copy settings
                    </button>
                    <span role='status' className='text-muted-foreground'>
                      {message || 'This browser only'}
                    </span>
                    <button
                      className='font-medium hover:underline'
                      onClick={restore}
                    >
                      Reset defaults
                    </button>
                    {fallback && (
                      <textarea
                        readOnly
                        aria-label='Settings to copy'
                        className='col-span-2 h-24'
                        value={fallback}
                        onFocus={(e) => e.target.select()}
                      />
                    )}
                  </div>
                </>
              )}
            </section>
          ) : (
            <button
              className='flex items-center gap-2 rounded-full border bg-card px-4 py-2 text-sm shadow-lg hover:bg-accent'
              onClick={() => {
                setGlowPreview('Auto')
                setOpen(true)
              }}
            >
              <SlidersHorizontal size={15} />
              Tune gallery
            </button>
          )}
        </div>
      )}
    </div>
  )
}
