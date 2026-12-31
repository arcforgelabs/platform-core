import { useEffect, useMemo, useState } from 'react'
import { cn } from '@/lib/utils'

// A density ramp from empty to full. One ramp, one colour and one font keep
// every agent in the same style; only the pattern differs.
const RAMP = ' .·:-=+*#%@'

// FNV-1a: the same name always gives the same art.
function hash(text: string) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

// A small seeded generator (mulberry32).
function random(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Three waves and one soft light, all from the seed, give a contour field.
// Step t moves each wave by its own amount, so the blobs drift.
export function asciiArt(seed: string, cols: number, rows: number, t = 0) {
  const r = random(hash(seed))
  const waves = Array.from({ length: 3 }, () => ({
    fx: 0.05 + r() * 0.18,
    fy: 0.12 + r() * 0.35,
    phase: r() * Math.PI * 2,
    angle: r() * Math.PI,
  })).map((w, i) => ({ ...w, phase: w.phase + t * 0.35 * (0.6 + i * 0.35) }))
  const lx = 0.3 + r() * 0.4
  const ly = 0.35 + r() * 0.3
  const lines: string[] = []
  for (let y = 0; y < rows; y++) {
    let line = ''
    for (let x = 0; x < cols; x++) {
      let v = 0
      for (const w of waves) {
        const u = x * Math.cos(w.angle) + y * 2 * Math.sin(w.angle)
        v += Math.sin(u * w.fx + w.phase) * Math.cos(y * w.fy - w.phase)
      }
      const dx = x / cols - lx
      const dy = (y / rows - ly) * 0.5
      const light = Math.exp(-(dx * dx + dy * dy) * 9)
      // A glow with wave texture; low values stay blank, so the art breathes.
      const n = Math.max(0, Math.min(1, light * 1.1 + (v / 3) * 0.35 - 0.3))
      line += RAMP[Math.round(n * (RAMP.length - 1))]
    }
    lines.push(line)
  }
  return lines.join('\n')
}

const STEP = 450 // ms per drift step: stepped, never smooth

export function AsciiArt({
  seed,
  cols = 72,
  rows = 14,
  drift = false,
  className,
}: {
  seed: string
  cols?: number
  rows?: number
  // Move the blobs one step every 450 ms. Reduced motion keeps them still.
  drift?: boolean
  className?: string
}) {
  const [t, setT] = useState(0)
  useEffect(() => {
    if (!drift) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const id = window.setInterval(() => {
      if (!document.hidden) setT((n) => n + 1)
    }, STEP)
    return () => window.clearInterval(id)
  }, [drift])
  const step = drift ? t : 0
  const art = useMemo(
    () => asciiArt(seed, cols, rows, step),
    [seed, cols, rows, step]
  )
  return (
    <pre
      aria-hidden
      className={cn(
        'pointer-events-none overflow-hidden font-mono text-[10px] leading-[10px] whitespace-pre select-none',
        className
      )}
    >
      {art}
    </pre>
  )
}
