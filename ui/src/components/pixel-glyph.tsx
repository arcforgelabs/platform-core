import { cn } from '@/lib/utils'

// A pixel-art icon drawn from a bitmap, as the Blacksmith home draws each
// product: its own glyph, a pixel copy of its rail icon (24 Nov
// 2026: not the same picture for each row). '#' is a full pixel, '+' a dim
// one. On hover of the nearest .group the dim pixels step to full, one row
// after another.
export function PixelGlyph({
  rows,
  cell = 8,
  gap = 0,
  hoverPulse = false,
  className,
}: {
  rows: string[]
  // CSS px per pixel, gap included.
  cell?: number
  // Space between pixels. 0 draws solid strokes, as Blacksmith's glyphs.
  gap?: number
  hoverPulse?: boolean
  className?: string
}) {
  const w = Math.max(...rows.map((r) => r.length))
  const h = rows.length
  return (
    <svg
      aria-hidden
      width={w * cell}
      height={h * cell}
      viewBox={`0 0 ${w * cell} ${h * cell}`}
      shapeRendering='crispEdges'
      className={cn('shrink-0', className)}
    >
      {rows.flatMap((row, y) =>
        [...row].map((c, x) =>
          c === '#' || c === '+' ? (
            <rect
              key={`${x}-${y}`}
              x={x * cell}
              y={y * cell}
              width={cell - gap}
              height={cell - gap}
              fill='currentColor'
              style={{
                transitionDelay: `${y * 35}ms`,
                animationDelay: hoverPulse ? `${x * 24}ms` : undefined,
              }}
              className={cn(
                'motion-safe:transition-opacity motion-safe:duration-150 motion-safe:ease-[steps(2)]',
                c === '+' && 'opacity-35 group-hover:opacity-100',
                hoverPulse &&
                  'motion-safe:group-hover:animate-[activity-glyph-pulse_220ms_ease-out]'
              )}
            />
          ) : null
        )
      )}
    </svg>
  )
}
