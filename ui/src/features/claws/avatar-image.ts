// OpenClaw 2026.12.4 avatar-picker uses the same compact image format for
// Lobster Dex and uploads. Never forward source files, SVG markup or paths.
export async function avatarImage(source: string | File) {
  if (
    typeof source !== 'string' &&
    (source.size > 2097152 || !/^image\/(png|jpeg|webp)$/.test(source.type))
  )
    throw Error('Choose a PNG, JPEG or WebP image up to 2 MB.')
  const image = new Image()
  const url =
    typeof source === 'string'
      ? '/lobsterdex/' + source + '.svg'
      : URL.createObjectURL(source)
  try {
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('Image processing is unavailable.')
    // Crop uploads before resizing so wide photos keep the full portrait resolution.
    const side = Math.min(image.naturalWidth, image.naturalHeight)
    const width = typeof source === 'string' ? image.naturalWidth : side
    const height = typeof source === 'string' ? image.naturalHeight : side
    for (const size of [96, 64, 48]) {
      const scale = Math.min(1, size / Math.max(width, height))
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      ctx.drawImage(
        image,
        (image.naturalWidth - width) / 2,
        (image.naturalHeight - height) / 2,
        width,
        height,
        0,
        0,
        canvas.width,
        canvas.height
      )
      if (size === 96) {
        const webp = canvas.toDataURL('image/webp', 0.8)
        if (webp.startsWith('data:image/webp') && webp.length <= 16000)
          return webp
        if (
          ctx
            .getImageData(0, 0, canvas.width, canvas.height)
            .data.every((v, i) => i % 4 !== 3 || v === 255)
        ) {
          const jpeg = canvas.toDataURL('image/jpeg', 0.85)
          if (jpeg.length <= 16000) return jpeg
        }
      }
      const png = canvas.toDataURL('image/png')
      if (png.length <= 16000) return png
    }
    throw Error('Choose a less detailed image.')
  } finally {
    if (typeof source !== 'string') URL.revokeObjectURL(url)
  }
}
