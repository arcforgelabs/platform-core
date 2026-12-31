import { cn } from '@/lib/utils'
import { SPRITES } from './pixel-sprites'

// A pixel-art item picked from a name, as the Blacksmith console's pixel
// tiles: a rocket, key, robot, cat and more on a faint 12 by 12 grid, so each
// agent gets a recognisable, stable mark (24 Nov 2026). Pure: the
// same name always draws the same item.
function hash(text: string) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

const names = Object.keys(SPRITES)

export function pixelItem(name: string) {
  return names[hash(name) % names.length]
}

export function PixelIcon({
  name,
  item,
  rows: own,
  bare,
  className,
}: {
  name: string
  // Draw this item instead of the one picked from the name.
  item?: keyof typeof SPRITES
  // Draw these 12 by 12 rows instead of a named item.
  rows?: string[]
  // Leave out the faint grid behind the item.
  bare?: boolean
  className?: string
}) {
  const rows = own ?? SPRITES[item ?? pixelItem(name)]
  const cells: { x: number; y: number; tone: string }[] = []
  rows.forEach((row, y) =>
    [...row].forEach((tone, x) => cells.push({ x, y, tone }))
  )
  return (
    <svg
      viewBox='-1 -1 14 14'
      aria-hidden
      className={cn('shrink-0', className)}
      shapeRendering='crispEdges'
    >
      {cells
        .filter((c) => !bare || c.tone !== '.')
        .map((c) => (
          <rect
            key={`${c.x}-${c.y}`}
            x={c.x + 0.1}
            y={c.y + 0.1}
            width={0.8}
            height={0.8}
            className={cn(
              'fill-current',
              c.tone === '#'
                ? 'opacity-100'
                : c.tone === '+'
                  ? 'opacity-45'
                  : 'opacity-[0.07]'
            )}
          />
        ))}
    </svg>
  )
}
