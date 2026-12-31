// The dot lattice stays anchored to the card. Sample the same pointer field
// across the entire gallery, including the space between adjacent cards.
export const dotBands = 12

export function paintDots(
  layer: HTMLElement,
  rect: DOMRect,
  studio: HTMLElement,
  style: CSSStyleDeclaration,
  x: number,
  y: number,
  mouseX: number,
  mouseY: number
) {
  const mask = layer.querySelector('mask')
  if (!mask) return
  const read = (key: string) =>
    parseFloat(style.getPropertyValue('--gallery-' + key))
  const radius = read('radius')
  const pitch = read('pitch')
  const strength = studio.dataset.distort === 'true' ? read('warp') / 100 : 0
  const reveal = studio.dataset.reveal === 'true'
  const { width, height, left, top } = rect
  const cx = x - left,
    cy = y - top
  const vx = studio.dataset.trailOnly === 'true' ? 0 : mouseX - x
  const vy = studio.dataset.trailOnly === 'true' ? 0 : mouseY - y
  if (
    Math.max(cx, cx + vx) < -radius ||
    Math.min(cx, cx + vx) > width + radius ||
    Math.max(cy, cy + vy) < -radius ||
    Math.min(cy, cy + vy) > height + radius
  ) {
    layer.style.removeProperty('--dot-mask')
    return
  }
  const length2 = vx * vx + vy * vy
  const flow = studio.dataset.flow
  const paths = Array<string>(dotBands).fill('')
  const fade = read('edge') / 100
  for (
    let j = height / 2 - Math.floor(height / 2 / pitch) * pitch;
    j < height;
    j += pitch
  ) {
    for (
      let i = width / 2 - Math.floor(width / 2 / pitch) * pitch;
      i < width;
      i += pitch
    ) {
      const t = length2
        ? Math.max(0, Math.min(1, ((i - cx) * vx + (j - cy) * vy) / length2))
        : 0
      const dx = i - cx - vx * t,
        dy = j - cy - vy * t
      const d2 = (dx * dx + dy * dy) / (radius * radius)
      if (reveal && d2 >= 1) continue
      const force = Math.max(0, 1 - d2) ** 2 * strength
      let u = i,
        v = j
      if (force) {
        if (flow === 'Bubble') {
          u += dx * force * 0.92
          v += dy * force * 0.92
        } else if (flow === 'Glass') {
          u -= dx * force * 0.65
          v -= dy * force * 0.65
        } else {
          const a = force * 1.8
          const sin = Math.sin(a),
            cos = Math.cos(a)
          u += dx * (cos - 1) - dy * sin
          v += dy * (cos - 1) + dx * sin
        }
      }
      const falloff =
        reveal && fade > 0 ? Math.min(1, (1 - Math.sqrt(d2)) / fade) : 1
      const band = Math.round(
        falloff * falloff * (3 - 2 * falloff) * (dotBands - 1)
      )
      if (!band) continue
      paths[band] += 'M' + u.toFixed(1) + ' ' + v.toFixed(1) + 'h0.01'
    }
  }
  mask
    .querySelectorAll('path')
    .forEach((path, i) => path.setAttribute('d', paths[i]))
  layer.style.setProperty('--dot-mask', 'url(#' + mask.id + ')')
}
