import { HttpError } from './authz'
import type { ConsoleDb } from './db'

export function decodeImage(data: unknown) {
  const invalid = () =>
    new HttpError(400, 'Choose a PNG, JPEG or WebP image up to 1.4 MB.')
  if (typeof data !== 'string' || data.length > 1_866_691) throw invalid()
  const match =
    /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(data)
  if (!match) throw invalid()
  let raw: string
  try {
    raw = atob(match[2])
  } catch {
    throw invalid()
  }
  const type = match[1]
  if (
    raw.length > 1_400_000 ||
    raw.length < 16 ||
    !(type === 'png'
      ? raw.startsWith('\x89PNG\r\n\x1a\n')
      : type === 'jpeg'
        ? raw.startsWith('\xff\xd8\xff')
        : raw.startsWith('RIFF') && raw.slice(8, 12) === 'WEBP')
  )
    throw invalid()
  return new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))], {
    type: 'image/' + type,
  })
}

export async function readImage(
  db: ConsoleDb,
  ticket: string,
  id: string,
  request: Request
) {
  if (request.method !== 'GET') return new Response(null, { status: 405 })
  const row = await db
    .prepare(
      'SELECT image_data FROM support_messages WHERE ticket_id = ? AND id = ?'
    )
    .bind(ticket, Number(id))
    .first<{ image_data: string | null }>()
  if (!row?.image_data) throw new HttpError(404, 'not found')
  return new Response(decodeImage(row.image_data), {
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  })
}
