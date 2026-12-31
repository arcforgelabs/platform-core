import { useEffect, useRef } from 'react'

// One mascot drawn as the card draws it (pixel-rain.tsx): each sprite pixel
// a filled square with a one-pixel gap, '#' full and '+' at 45%, on whole
// device pixels so no cell blurs or drops out at any screen scale (
// 24 Nov 2026: the first previews, a scaled SVG, were not true to the art).
export function MascotPreview({
  rows,
  cell: CELL = 5,
}: {
  rows: string[]
  // CSS px per sprite pixel; the card uses 7.
  cell?: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = ref.current
    const ctx = cv?.getContext('2d')
    if (!cv || !ctx) return
    const dpr = window.devicePixelRatio || 1
    const cell = Math.max(2, Math.round(CELL * dpr))
    const gap = Math.max(1, Math.round(dpr))
    cv.width = cv.height = 12 * cell
    cv.style.width = cv.style.height = `${(12 * cell) / dpr}px`
    ctx.clearRect(0, 0, cv.width, cv.height)
    ctx.fillStyle = getComputedStyle(cv).color
    rows.forEach((row, y) =>
      [...row].forEach((c, x) => {
        if (c !== '#' && c !== '+') return
        ctx.globalAlpha = c === '#' ? 1 : 0.45
        ctx.fillRect(x * cell, y * cell, cell - gap, cell - gap)
      })
    )
  }, [rows, CELL])
  return (
    <canvas
      ref={ref}
      aria-hidden
      className='block text-primary [image-rendering:pixelated]'
    />
  )
}
