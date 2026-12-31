import { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'
import { MASCOTS } from './mascots'

// The agent card picture (24 Nov 2026): the agent's pixel mascot on
// the card's accent tint. At rest it is still and there is no rain. While the
// pointer is on the card, pixel rain rises in three depths and the mascot
// moves with the far layer; while the pointer moves over the card, the
// mascot steps toward it instead. Every motion is in whole rain-pixel steps,
// never smooth. Reduced motion keeps the picture still.

const TICK = 90 // ms per step
const RAIN = 4.5 // px per rain pixel
// Far is dim, slow and short; near is bright, fast and long.
const LAYERS = [
  { a: 0.14, every: 4, trail: 3, share: 0.5 },
  { a: 0.32, every: 2, trail: 5, share: 0.32 },
  { a: 0.75, every: 1, trail: 7, share: 0.18 },
]
const FADE_SHARE = 0.8 // drops that fade out part way up

type Drop = { L: number; x: number; y: number; k: number; end: number | null }

export type Pointer = { x: number; y: number; at: number; inside: boolean }

export function PixelRain({
  mascot,
  active,
  pointer,
  sprite: SPRITE = 7,
  className,
}: {
  // The agent's mascot: a key of MASCOTS.
  mascot: string
  // True while the pointer is on the card.
  active: boolean
  // Where the pointer is on the picture, from 0 to 1, and when it last moved.
  pointer: React.RefObject<Pointer>
  // CSS px per mascot pixel: 7 on the cards, 5 in the list rows (
  // 24 Nov 2026: smaller there, for the row's shorter picture).
  sprite?: number
  className?: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const activeRef = useRef(active)
  const kick = useRef<() => void>(() => {})

  useEffect(() => {
    const cv = canvas.current
    const ctx = cv?.getContext('2d')
    if (!cv || !ctx) return
    const rows = MASCOTS[mascot]
    const reduce = window.matchMedia?.(
      '(prefers-reduced-motion: reduce)'
    ).matches
    let W = 0
    let H = 0
    let cols = 0
    let gridRows = 0
    let drops: Drop[] = []
    let t = 0
    let level = 0
    let fx = 0
    let fy = 0
    let frame = 0
    let last = 0
    const rnd = (n: number) => Math.floor(Math.random() * n)
    const color = (v: string) =>
      getComputedStyle(cv).getPropertyValue(v).trim() || '#888'

    function spawn(L: number, anywhere: boolean): Drop {
      const { every } = LAYERS[L]
      return {
        L,
        x: rnd(cols),
        y: anywhere ? rnd(gridRows) : gridRows + rnd(gridRows),
        k: rnd(every),
        end:
          Math.random() < FADE_SHARE
            ? Math.floor(gridRows * (0.35 + Math.random() * 0.35))
            : null,
      }
    }
    // Opacity in three steps: in over the first 6 cells, out over the last 6.
    function fadeOf(p: Drop) {
      const d = gridRows - 1 - p.y
      let m = d < 0 ? 1 : Math.min(1, Math.ceil((d + 1) / 2) / 3)
      if (p.end !== null) {
        const left = p.end - d
        if (left <= 0) return 0
        if (left < 6) m = Math.min(m, Math.ceil(left / 2) / 3)
      }
      return m
    }
    function reset() {
      const r = cv!.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      W = Math.max(1, Math.round(r.width))
      H = Math.max(1, Math.round(r.height))
      cv!.width = W * dpr
      cv!.height = H * dpr
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
      cols = Math.ceil(W / RAIN)
      gridRows = Math.ceil(H / RAIN)
      const n = Math.round(cols * 0.9)
      drops = []
      LAYERS.forEach((Ly, i) => {
        for (let j = 0; j < Math.round(n * Ly.share); j++)
          drops.push(spawn(i, true))
      })
    }
    function step() {
      if (activeRef.current && level < 3) level++
      else if (!activeRef.current && level > 0) level--
      if (level === 0) {
        t = 0
        fx = 0
        fy = 0
        return
      }
      t++
      drops.forEach((p, i) => {
        const Ly = LAYERS[p.L]
        if ((t + p.k) % Ly.every) return
        p.y -= 1 // the rain rises
        if (p.y + Ly.trail < 0 || fadeOf(p) <= 0) drops[i] = spawn(p.L, false)
      })
      // Follow the pointer while it moves: up to 2 steps, one per beat.
      const P = pointer.current
      const moving = P.inside && performance.now() - P.at < 250
      const tx = moving
        ? Math.max(-2, Math.min(2, Math.round((P.x - 0.5) * 6)))
        : 0
      const ty = moving
        ? Math.max(-2, Math.min(2, Math.round((P.y - 0.5) * 6)))
        : 0
      fx += Math.sign(tx - fx)
      fy += Math.sign(ty - fy)
    }
    function draw() {
      ctx!.clearRect(0, 0, W, H)
      const accent = color('--primary')
      const muted = color('--muted-foreground')
      const cell = (x: number, y: number, c: string, a: number) => {
        ctx!.globalAlpha = a
        ctx!.fillStyle = c
        ctx!.fillRect(x * RAIN, y * RAIN, RAIN - 1, RAIN - 1)
      }
      const layer = (L: number, head: string) => {
        const Ly = LAYERS[L]
        drops.forEach((p) => {
          if (p.L !== L) return
          const f = fadeOf(p)
          if (f <= 0) return
          for (let k = 0; k < Ly.trail; k++) {
            const a =
              Ly.a *
              (k === 0
                ? 1
                : Math.max(0.15, 1 - Math.ceil((k * 3) / Ly.trail) / 3))
            cell(p.x, p.y + k, k === 0 ? head : muted, (a * f * level) / 3)
          }
        })
      }
      if (level > 0) {
        layer(0, muted)
        layer(1, muted)
        layer(2, accent)
      }
      // The mascot sits on the rain grid. At rest it is in the centre; while
      // the rain shows it rides the far layer, or follows the pointer.
      const size = Math.ceil((12 * SPRITE) / RAIN)
      let ox = Math.floor(cols / 2 - size / 2)
      let oy = Math.floor(gridRows / 2 - size / 2)
      if (level > 0) {
        if (fx || fy) {
          ox += fx
          oy += fy
        } else {
          const far = Math.floor(t / (LAYERS[0].every * 6)) % 3
          oy -= far - 1
        }
      }
      const px0 = ox * RAIN
      const py0 = oy * RAIN
      ctx!.globalAlpha = 1
      ctx!.fillStyle = accent
      rows.forEach((row, y) => {
        for (let x = 0; x < 12; x++) {
          const c = row[x]
          if (c !== '#' && c !== '+') continue
          // A gap keeps the mascot clear of the rain behind it.
          if (level > 0)
            ctx!.clearRect(
              px0 + x * SPRITE - RAIN,
              py0 + y * SPRITE - RAIN,
              SPRITE + 2 * RAIN,
              SPRITE + 2 * RAIN
            )
        }
      })
      rows.forEach((row, y) => {
        for (let x = 0; x < 12; x++) {
          const c = row[x]
          if (c !== '#' && c !== '+') continue
          ctx!.globalAlpha = c === '#' ? 1 : 0.45
          ctx!.fillStyle = accent
          ctx!.fillRect(
            px0 + x * SPRITE,
            py0 + y * SPRITE,
            SPRITE - 1,
            SPRITE - 1
          )
        }
      })
      ctx!.globalAlpha = 1
    }
    function loop(now: number) {
      frame = 0
      if (now - last >= TICK) {
        last = now
        step()
        draw()
      }
      // Run only while the rain shows or is stepping out.
      if (level > 0 || activeRef.current) frame = requestAnimationFrame(loop)
    }
    kick.current = () => {
      if (reduce || frame) return
      frame = requestAnimationFrame(loop)
    }
    const resize = new ResizeObserver(() => {
      reset()
      draw()
    })
    resize.observe(cv)
    // Redraw when the theme or accent changes.
    const theme = new MutationObserver(() => draw())
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-theme-mode'],
    })
    reset()
    draw()
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      theme.disconnect()
    }
  }, [mascot, pointer, SPRITE])

  useEffect(() => {
    activeRef.current = active
    if (active) kick.current()
  }, [active])

  return (
    <canvas
      ref={canvas}
      aria-hidden
      data-mascot={mascot}
      className={cn('block size-full', className)}
    />
  )
}
