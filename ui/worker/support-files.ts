// PDF and plain text files on a customer's support reply (#2397).
//
// Off unless SUPPORT_FILES is "true" and a scanner is bound. The Worker holds
// an upload in memory, checks it, has it scanned, then sends it to Chatwoot,
// which is the only file store. Nothing is stored before a clean result, so
// there is no quarantine copy to delete. A reply exists here only after
// Chatwoot confirms it. The browser keeps the file and retries with the same
// request ID. See docs/support-files.md.
import { HttpError } from './authz'
import {
  ChatwootApiError,
  ChatwootDestinationChanged,
  platformContactIdentifier,
  recoverPlatformMessage,
  type ChatwootPlatformMessage,
} from './chatwoot-api'
import type { chatwootClaimsConfig } from './chatwoot-claims'
import { CHATWOOT_REVIEW_DELAY } from './chatwoot-inbound'
import { holdChatwootLink } from './chatwoot-links'
import type { ConsoleDb } from './db'
import {
  assertRoom,
  insertMessage,
  ticketStateWrite,
  type Ticket,
  type TicketMessage,
} from './support-tickets'

export const FILE_MAX = 10_000_000
// The reply text, the file name and the form's own boundaries.
export const FILE_FORM_MAX = FILE_MAX + 32_000
// index.ts keeps this policy and does not put the console's own over it.
export const FILE_POLICY = "default-src 'none'; sandbox"
export const FILE_UPLOAD_HEADER = 'x-arcforge-upload'
export const FILE_UPLOAD =
  /^\/api\/accounts\/c[0-9a-hjkmnp-tv-z]{5}\/tickets\/s[0-9a-hjkmnp-tv-z]{9}\/files$/
export const FILE_DOWNLOAD = /^\/api\/.+\/tickets\/[^/]+\/files\/[^/]+$/
const ABANDONED = 24 * 60 * 60_000
const NAME_MAX = 100

export type SupportFile = {
  name: string
  type: 'application/pdf' | 'text/plain'
  bytes: Uint8Array<ArrayBuffer>
  sha256: string
}

// The scan result. Only "clean" lets a file through. A scanner that is down,
// slow or unsure must throw or answer "unscannable", never "clean".
type FileScan =
  | { verdict: 'clean'; engine: string }
  | { verdict: 'infected'; engine: string }
  | { verdict: 'unscannable'; engine: string }

// The scanner gets the bytes, type and hash. It never gets the file name, the
// customer, the account or the request.
type FileScanner = (
  file: Pick<SupportFile, 'bytes' | 'type' | 'sha256'>
) => Promise<FileScan>

export type SupportFilesEnv = {
  SUPPORT_FILES?: string
  // A Worker service binding, so that a scan never crosses the public web.
  SUPPORT_FILE_SCANNER?: Pick<Fetcher, 'fetch'>
  // Set only when the desk keeps files outside its own host, such as S3.
  SUPPORT_FILE_STORAGE_ORIGIN?: string
}

export type SupportFiles = { scan: FileScanner; storageOrigin?: string }

type Desk = NonNullable<ReturnType<typeof chatwootClaimsConfig>>

export function supportFilesConfig(
  env: SupportFilesEnv
): SupportFiles | undefined {
  if (env.SUPPORT_FILES !== 'true' || !env.SUPPORT_FILE_SCANNER) return
  return {
    scan: boundScanner(env.SUPPORT_FILE_SCANNER),
    storageOrigin: env.SUPPORT_FILE_STORAGE_ORIGIN || undefined,
  }
}

// POST /v1/scan with the raw bytes. The answer repeats the hash, so a result
// for one file cannot be used for another.
function boundScanner(service: Pick<Fetcher, 'fetch'>): FileScanner {
  return async ({ bytes, type, sha256 }) => {
    const response = await service.fetch('https://scanner.internal/v1/scan', {
      method: 'POST',
      headers: { 'content-type': type, 'x-content-sha256': sha256 },
      body: bytes,
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) throw new Error(`File scanner: ${response.status}`)
    const result = (await response.json()) as Partial<
      FileScan & { sha256: string }
    > | null
    if (
      result?.sha256 !== sha256 ||
      typeof result.engine !== 'string' ||
      !result.engine ||
      result.engine.length > 100 ||
      (result.verdict !== 'clean' &&
        result.verdict !== 'infected' &&
        result.verdict !== 'unscannable')
    )
      throw new Error('File scanner: invalid result')
    return { verdict: result.verdict, engine: result.engine }
  }
}

async function sha256(data: BufferSource) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
    (byte) => byte.toString(16).padStart(2, '0')
  ).join('')
}

const refuse = () =>
  new HttpError(400, 'Choose a PDF or plain text file up to 10 MB.')

function latin1(bytes: Uint8Array) {
  return new TextDecoder('latin1').decode(bytes)
}

// Path parts, control characters and hidden direction marks can make a file
// look like another type.
function safeName(name: string, extension: string) {
  const stem = name
    .slice(0, -extension.length)
    .replace(/[\p{C}\\/:*?"<>|]/gu, '_')
    .trim()
    .replace(/^\.+/, '')
  const short = Array.from(stem)
    .slice(0, NAME_MAX - extension.length)
    .join('')
  return (short || 'file') + extension
}

// Checks the bytes, not only the type the browser declares.
export async function checkFile(file: File): Promise<SupportFile> {
  if (file.size < 1 || file.size > FILE_MAX) throw refuse()
  const extension = /\.(?:pdf|txt|log)$/i.exec(file.name)?.[0].toLowerCase()
  if (!extension) throw refuse()
  const type = extension === '.pdf' ? 'application/pdf' : 'text/plain'
  const declared = file.type.split(';')[0].trim().toLowerCase()
  // Some systems give a .log file no type.
  if (
    declared !== type &&
    !(
      type === 'text/plain' &&
      ['', 'application/octet-stream'].includes(declared)
    )
  )
    throw refuse()
  const bytes = new Uint8Array(await file.arrayBuffer())
  const pdf = latin1(bytes.subarray(0, 5)) === '%PDF-'
  if (type === 'application/pdf') {
    if (!pdf || !latin1(bytes.subarray(-1024)).includes('%%EOF')) throw refuse()
    // No scanner can read a locked PDF.
    if (/\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(latin1(bytes)))
      throw new HttpError(400, 'Remove the password from this PDF first.')
  } else {
    let content: string
    try {
      content = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: false,
      }).decode(bytes)
    } catch {
      throw refuse()
    }
    // Text has no control characters except tab, line feed, form feed and
    // carriage return.
    // eslint-disable-next-line no-control-regex
    if (pdf || /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(content)) throw refuse()
  }
  return {
    name: safeName(file.name, extension),
    type,
    bytes,
    sha256: await sha256(bytes),
  }
}

type Row = {
  id: string
  message_id: number | null
  request_digest: string
  source_id: string
  attempted_at: number | null
}

// A Worker can be live before 0055 adds the table.
export async function acceptsFiles(db: ConsoleDb) {
  try {
    await db.prepare('SELECT id FROM support_files LIMIT 0').all()
    return true
  } catch (error) {
    if (
      error instanceof Error &&
      /no such table: support_files|relation "support_files" does not exist/i.test(
        error.message
      )
    )
      return false
    throw error
  }
}

// Files go only to the Platform inbox, where the desk has checked who the
// customer is. A claimed email or text request gets private notes instead, so
// it never takes a file.
async function platformLink(db: ConsoleDb, desk: Desk, ticket: Ticket) {
  const row = await db
    .prepare(
      `SELECT conversation_id, contact_id FROM support_chatwoot_links
        WHERE ticket_id = ? AND account_id = ? AND inbox_id = ?
          AND destination_blocked = 0 AND destination_proof IS NULL`
    )
    .bind(ticket.id, desk.accountId, desk.platformInboxId)
    .first<{ conversation_id: number; contact_id: number }>()
  if (!row) return
  return {
    accountId: desk.accountId,
    inboxId: desk.platformInboxId,
    conversationId: row.conversation_id,
    contactId: row.contact_id,
    expectedIdentifier: await platformContactIdentifier(
      ticket.account,
      ticket.openedBy
    ),
  }
}

export async function takesFiles(db: ConsoleDb, desk: Desk, ticket: Ticket) {
  return (await acceptsFiles(db)) && !!(await platformLink(db, desk, ticket))
}

/** The caller has already checked that this person may read the ticket. */
export async function withFiles(
  db: ConsoleDb,
  ticketId: string,
  messages: TicketMessage[]
) {
  const { results } = await db
    .prepare(
      `SELECT id, message_id, name, type, size FROM support_files
        WHERE ticket_id = ? AND message_id IS NOT NULL`
    )
    .bind(ticketId)
    .all<{
      id: string
      message_id: number
      name: string
      type: string
      size: number
    }>()
  const files = new Map(
    results.map(({ message_id, ...file }) => [message_id, file])
  )
  return messages.map((message) => {
    const file = files.get(message.id)
    return file ? { ...message, file } : message
  })
}

const unconfirmed = () =>
  new HttpError(
    503,
    'We could not confirm that your file arrived. Keep it here and send again in a few minutes.'
  )

/** The caller has already checked that this person may reply to the ticket. */
export async function sendFile(
  db: ConsoleDb,
  desk: Desk,
  files: SupportFiles,
  ticket: Ticket,
  input: {
    by: string
    name: string
    body: string
    file: SupportFile
    requestId: string
    syncStatusInChatwoot?: boolean
  }
): Promise<number | null> {
  const { by, body, file, requestId } = input
  const link = await platformLink(db, desk, ticket)
  if (!link)
    throw new HttpError(409, 'This request cannot take files yet. Try later.')
  const digest = await sha256(
    new TextEncoder().encode(
      JSON.stringify([body, file.name, file.type, file.sha256])
    )
  )
  const find = () =>
    db
      .prepare(
        `SELECT id, message_id, request_digest, source_id, attempted_at
           FROM support_files
          WHERE ticket_id = ? AND author_uid = ? AND request_id = ?`
      )
      .bind(ticket.id, by, requestId)
      .first<Row>()

  let row = await find()
  if (!row) {
    // The same ID on a reply with no file is a different request.
    const other = await db
      .prepare(
        'SELECT id FROM support_messages WHERE ticket_id = ? AND author_uid = ? AND request_id = ?'
      )
      .bind(ticket.id, by, requestId)
      .first()
    if (other) return null
    await assertRoom(db, ticket.id)
    let scan: FileScan
    try {
      scan = await files.scan(file)
    } catch {
      throw new HttpError(
        503,
        'We could not check this file. Nothing was sent. Try again.'
      )
    }
    if (scan.verdict !== 'clean')
      throw new HttpError(
        400,
        scan.verdict === 'infected'
          ? 'This file did not pass our safety check. Nothing was sent.'
          : 'We could not read this file to check it. Nothing was sent.'
      )
    await db
      .prepare(
        `INSERT INTO support_files
           (id, ticket_id, author_uid, request_id, request_digest, name, type,
            size, sha256, scan_engine, source_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
      )
      .bind(
        crypto.randomUUID(),
        ticket.id,
        by,
        requestId,
        digest,
        file.name,
        file.type,
        file.bytes.length,
        file.sha256,
        scan.engine,
        `arcforge-message:${crypto.randomUUID()}`,
        Date.now()
      )
      .run()
    row = await find()
    if (!row) throw unconfirmed()
  }
  if (row.request_digest !== digest) return null
  if (row.message_id !== null) return row.message_id

  const intent = row
  const message: ChatwootPlatformMessage = {
    sourceId: intent.source_id,
    text: body,
    direction: 'incoming',
    file: {
      name: file.name,
      data: new Blob([file.bytes], { type: file.type }),
    },
  }
  // The scan can take a minute, so read the clock when the send starts.
  let claimed = 0
  let remote: number | undefined
  try {
    if (intent.attempted_at !== null) {
      remote = await recoverPlatformMessage(desk.reader, link, message)
      if (remote === undefined) {
        // The first send may still be on its way. Send again only when it is
        // old and the conversation does not have it.
        if (intent.attempted_at > Date.now() - CHATWOOT_REVIEW_DELAY)
          throw unconfirmed()
        await db
          .prepare(
            'UPDATE support_files SET attempted_at = NULL WHERE id = ? AND attempted_at = ? AND message_id IS NULL'
          )
          .bind(intent.id, intent.attempted_at)
          .run()
      }
    }
    remote ??= await desk.reader.sendPlatformMessage(
      link,
      message,
      async () => {
        const at = Date.now()
        const claim = await db
          .prepare(
            `UPDATE support_files SET attempted_at = ?
              WHERE id = ? AND attempted_at IS NULL AND message_id IS NULL
                AND EXISTS (SELECT 1 FROM support_chatwoot_links
                  WHERE ticket_id = ? AND destination_blocked = 0)`
          )
          .bind(at, intent.id, ticket.id)
          .run()
        if (claim.meta.changes !== 1) return false
        claimed = at
        return true
      }
    )
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (error instanceof ChatwootDestinationChanged) {
      await holdChatwootLink(db, link)
      throw new HttpError(409, 'This request cannot take files.')
    }
    // Chatwoot refused it, so it was not stored and may be sent again.
    if (
      claimed &&
      error instanceof ChatwootApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      await db
        .prepare(
          'UPDATE support_files SET attempted_at = NULL WHERE id = ? AND attempted_at = ? AND message_id IS NULL'
        )
        .bind(intent.id, claimed)
        .run()
      throw new HttpError(503, 'Support did not accept the file. Try again.')
    }
    throw unconfirmed()
  }

  // A retry can find a send from minutes ago. The reply keeps the time it was
  // sent, and does not undo a staff reply or a close that came after it.
  const now = Date.now()
  const sentAt = claimed || (intent.attempted_at ?? now)
  try {
    await db.batch([
      // Wait for a desk import that holds this ticket, so that the next
      // statement sees the messages it added.
      db
        .prepare(
          'UPDATE support_tickets SET updated_at = updated_at WHERE id = ?'
        )
        .bind(ticket.id),
      // The desk's own notice can arrive first and import this reply as text.
      db
        .prepare(
          'DELETE FROM support_messages WHERE ticket_id = ? AND chatwoot_message_id = ?'
        )
        .bind(ticket.id, remote),
      insertMessage(
        db,
        ticket.id,
        { by, name: input.name, kind: 'customer', body, requestId },
        sentAt
      ),
      await ticketStateWrite(
        db,
        ticket.id,
        'open',
        { by, name: input.name, kind: 'customer' },
        now,
        input.syncStatusInChatwoot,
        {
          sql: ` AND (closed_at IS NULL OR closed_at <= ?) AND NOT EXISTS (
            SELECT 1 FROM support_messages later
             WHERE later.ticket_id = support_tickets.id
               AND later.author_kind = 'staff' AND later.at > ?)`,
          args: [sentAt, sentAt],
        }
      ),
      // Marks the reply as delivered, so that the text-only sender skips it.
      // The draft helper cannot read files, so it skips it too.
      db
        .prepare(
          `INSERT INTO support_chatwoot_delivery
             (message_id, source_id, attempted_at, remote_message_id, draft_attempted_at)
           SELECT id, ?, ?, ?, ? FROM support_messages
            WHERE ticket_id = ? AND author_uid = ? AND request_id = ?`
        )
        .bind(intent.source_id, sentAt, remote, now, ticket.id, by, requestId),
      db
        .prepare(
          `UPDATE support_files SET message_id = (
             SELECT id FROM support_messages
              WHERE ticket_id = ? AND author_uid = ? AND request_id = ?)
            WHERE id = ?`
        )
        .bind(ticket.id, by, requestId, intent.id),
    ])
  } catch (error) {
    // A second copy of this request finished first. Its reply is the one.
    const saved = await find()
    if (saved?.message_id == null) throw error
    return saved.message_id
  }
  const saved = await find()
  if (saved?.message_id == null) throw unconfirmed()
  return saved.message_id
}

/** The caller checks the person's access to the ticket on every download. */
export async function readFile(
  db: ConsoleDb,
  desk: Desk,
  files: SupportFiles,
  ticket: Ticket,
  id: string
) {
  const missing = () => new HttpError(404, 'not found')
  if (!(await acceptsFiles(db))) throw missing()
  const row = await db
    .prepare(
      `SELECT f.name, f.type, f.size, f.source_id, d.remote_message_id
         FROM support_files f
         JOIN support_messages m ON m.id = f.message_id AND m.ticket_id = f.ticket_id
         JOIN support_chatwoot_delivery d ON d.message_id = f.message_id
        WHERE f.id = ? AND f.ticket_id = ? AND d.remote_message_id IS NOT NULL`
    )
    .bind(id, ticket.id)
    .first<{
      name: string
      type: SupportFile['type']
      size: number
      source_id: string
      remote_message_id: number
    }>()
  const link = row && (await platformLink(db, desk, ticket))
  if (!row || !link) throw missing()
  let body: ReadableStream
  try {
    body = await desk.reader.platformFile(
      link,
      row.remote_message_id,
      { sourceId: row.source_id, size: row.size },
      files.storageOrigin
    )
  } catch (error) {
    if (error instanceof ChatwootApiError && error.status === 404)
      throw missing()
    // Never pass on the desk's error: it can hold a signed address.
    throw new HttpError(503, 'This file is unavailable. Try again.')
  }
  const plain = row.name.replace(/[^\x20-\x7e]|["\\%]/g, '_')
  const encoded = encodeURIComponent(row.name).replace(
    /['()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  )
  return new Response(body, {
    headers: {
      'Content-Type':
        row.type === 'text/plain' ? 'text/plain; charset=utf-8' : row.type,
      'Content-Length': String(row.size),
      'Content-Disposition': `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': FILE_POLICY,
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

// An abandoned upload has no bytes here. Remove its name and hash after a day.
export async function pruneFiles(db: ConsoleDb, now = Date.now()) {
  if (!(await acceptsFiles(db))) return
  await db
    .prepare(
      'DELETE FROM support_files WHERE message_id IS NULL AND created_at < ?'
    )
    .bind(now - ABANDONED)
    .run()
}
