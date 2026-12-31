import { useEffect, useState } from 'react'

// Sample the visible centre crop only. Weight colourful pixels over a neutral
// background, then average within the strongest colour cluster.
async function sample(src: string) {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const side = Math.min(image.naturalWidth, image.naturalHeight)
  ctx.drawImage(
    image,
    (image.naturalWidth - side) / 2,
    (image.naturalHeight - side) / 2,
    side,
    side,
    0,
    0,
    32,
    32
  )
  const pixels = ctx.getImageData(0, 0, 32, 32).data
  const bins = new Map<
    number,
    { weight: number; r: number; g: number; b: number }
  >()
  for (let i = 0; i < pixels.length; i += 4) {
    const x = ((i / 4) % 32) - 15.5,
      y = Math.floor(i / 128) - 15.5
    if (x * x + y * y > 256) continue
    const r = pixels[i],
      g = pixels[i + 1],
      b = pixels[i + 2],
      a = pixels[i + 3]
    const high = Math.max(r, g, b),
      low = Math.min(r, g, b)
    if (a < 100 || high < 35 || low > 232) continue
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5)
    const bin = bins.get(key) ?? { weight: 0, r: 0, g: 0, b: 0 }
    const weight = a * (1 + (high - low) / 24)
    bin.weight += weight
    bin.r += weight * r
    bin.g += weight * g
    bin.b += weight * b
    bins.set(key, bin)
  }
  const best = [...bins.values()].sort((a, b) => b.weight - a.weight)[0]
  if (!best) return
  const peak = Math.max(best.r, best.g, best.b)
  const scale = Math.max(1 / best.weight, 150 / peak)
  return (
    '#' +
    [best.r, best.g, best.b]
      .map((c) =>
        Math.round(c * scale)
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  )
}

// The gallery, header and Home can all request the same compact avatar.
const cache = new Map<string, Promise<string | undefined>>()
export function useAvatarAccent(src?: string) {
  const [result, setResult] = useState<{ src: string; color?: string }>()
  useEffect(() => {
    if (!src) return
    let active = true
    let request = cache.get(src)
    if (!request) {
      request = sample(src).catch(() => undefined)
      if (cache.size >= 32) cache.delete(cache.keys().next().value!)
      cache.set(src, request)
    }
    void request.then((color) => {
      if (active) setResult({ src, color })
    })
    return () => {
      active = false
    }
  }, [src])
  return result?.src === src ? result?.color : undefined
}
