// Error reports to Sentry (platform thread "console errors to Sentry",
// 14 Nov 2026). The browser sends its reports to POST /api/errors on this
// Worker (Sentry's "tunnel" option), never straight to Sentry. The Worker:
//   - keeps the real Sentry address (var SENTRY_DSN) out of the page,
//   - takes only error events, nothing else (no sessions, no replays),
//   - removes anything that can name a person, then forwards to Sentry.
// Its own unhandled errors go the same way (reportWorkerError).
// Without SENTRY_DSN nothing leaves the Worker: the route answers 204.
// Grafana reads the Sentry project and sends the alerts
// (tofu/grafana/sentry.tf).

export interface ErrorsEnv {
  SENTRY_DSN?: string
  CONSOLE_ORIGIN?: string
}

// The page's placeholder address (src/lib/error-reports.ts). The SDK needs a
// well-formed address; the Worker swaps in the real one.
export const PLACEHOLDER_DSN = 'https://console@console.invalid/1'

// A browser report is a few kilobytes. More is not a real error report.
const MAX_REPORT = 64 * 1024

interface Dsn {
  dsn: string
  host: string
  projectId: string
}

function parseDsn(value: string | undefined): Dsn | null {
  if (!value) return null
  try {
    const u = new URL(value)
    const projectId = u.pathname.replace(/^\/+/, '')
    if (u.protocol !== 'https:' || !u.username || !/^\d+$/.test(projectId))
      return null
    return { dsn: value, host: u.host, projectId }
  } catch {
    return null
  }
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g

function redact(text: string): string {
  return text.replace(EMAIL, '[email]')
}

function pathOnly(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined
  try {
    const u = new URL(url, 'https://platform.invalid')
    return u.pathname
  } catch {
    return undefined
  }
}

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const text = (value: unknown, max = 200) =>
  typeof value === 'string' ? redact(value).slice(0, max) : undefined
const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

// A stack frame, rebuilt: file paths without query or hash, no local
// variables, no source lines.
function scrubFrame(frame: unknown): Json | null {
  if (!isObject(frame)) return null
  const path = (v: unknown) => {
    if (typeof v !== 'string') return undefined
    const p = v.startsWith('http') ? pathOnly(v) : v.split(/[?#]/)[0]
    return p === undefined ? undefined : redact(p).slice(0, 500)
  }
  return {
    filename: path(frame.filename),
    abs_path: path(frame.abs_path),
    function: text(frame.function),
    module: text(frame.module),
    lineno: num(frame.lineno),
    colno: num(frame.colno),
    in_app: typeof frame.in_app === 'boolean' ? frame.in_app : undefined,
  }
}

function scrubStack(stack: unknown): Json | undefined {
  if (!isObject(stack) || !Array.isArray(stack.frames)) return undefined
  return {
    frames: stack.frames
      .slice(-50)
      .map(scrubFrame)
      .filter((f) => f !== null),
  }
}

function scrubMechanism(mechanism: unknown): Json | undefined {
  if (!isObject(mechanism)) return undefined
  return {
    type: text(mechanism.type, 50),
    handled:
      typeof mechanism.handled === 'boolean' ? mechanism.handled : undefined,
  }
}

// Tags: short strings only, both sides redacted.
function scrubTags(tags: unknown): Json | undefined {
  if (!isObject(tags)) return undefined
  const out: Json = {}
  for (const [k, v] of Object.entries(tags).slice(0, 20))
    if (typeof v === 'string') out[redact(k).slice(0, 32)] = text(v)
  return out
}

// Keep only what helps fix the bug: the error, its stack, the page path,
// the browser and the release. No user, no headers, no cookies, no query
// strings, no request bodies, no console lines, no extra data.
function scrubEvent(event: Json): Json {
  const out: Json = {}
  for (const k of [
    'event_id',
    'timestamp',
    'platform',
    'level',
    'logger',
    'release',
    'environment',
  ])
    if (typeof event[k] === 'string' || typeof event[k] === 'number')
      out[k] = event[k]
  const tags = scrubTags(event.tags)
  if (tags) out.tags = tags
  if (isObject(event.sdk))
    out.sdk = {
      name: text(event.sdk.name, 64),
      version: text(event.sdk.version, 32),
    }

  if (typeof event.message === 'string') out.message = text(event.message, 2000)

  const exception = event.exception
  if (isObject(exception) && Array.isArray(exception.values))
    out.exception = {
      values: exception.values
        .slice(0, 5)
        .filter(isObject)
        .map((v) => ({
          type: text(v.type),
          value: text(v.value, 2000),
          mechanism: scrubMechanism(v.mechanism),
          stacktrace: scrubStack(v.stacktrace),
        })),
    }

  const path = isObject(event.request) ? pathOnly(event.request.url) : undefined
  if (path) out.request = { url: path }

  // Browser, system and runtime: name and version only.
  const contexts = event.contexts
  if (isObject(contexts)) {
    const keep: Json = {}
    for (const k of ['browser', 'os', 'device', 'runtime']) {
      const c = contexts[k]
      if (isObject(c))
        keep[k] = Object.fromEntries(
          (['name', 'version', 'family', 'model'] as const)
            .filter((f) => typeof c[f] === 'string')
            .map((f) => [f, text(c[f], 64)])
        )
    }
    out.contexts = keep
  }

  // Page moves only, as paths: they show the steps before the error.
  const crumbs = event.breadcrumbs
  const list = Array.isArray(crumbs)
    ? crumbs
    : isObject(crumbs)
      ? crumbs.values
      : undefined
  if (Array.isArray(list))
    out.breadcrumbs = list
      .filter(isObject)
      .filter((b) => b.category === 'navigation')
      .slice(-20)
      .map((b) => {
        const data = isObject(b.data) ? b.data : {}
        return {
          category: 'navigation',
          timestamp: num(b.timestamp),
          data: { from: pathOnly(data.from), to: pathOnly(data.to) },
        }
      })

  return out
}

// A Sentry envelope: a header line, then pairs of item header and payload.
// Only "event" items pass; the header gets the real address.
export function rewriteEnvelope(body: string, dsn: string): string | null {
  const lines = body.split('\n')
  let header: unknown
  try {
    header = JSON.parse(lines[0])
  } catch {
    return null
  }
  if (!isObject(header) || header.dsn !== PLACEHOLDER_DSN) return null
  const items: string[] = []
  for (let i = 1; i + 1 < lines.length; i += 2) {
    let item: unknown
    let payload: unknown
    try {
      item = JSON.parse(lines[i])
      if (!isObject(item) || item.type !== 'event') continue
      payload = JSON.parse(lines[i + 1])
    } catch {
      return null
    }
    if (!isObject(payload)) return null
    const clean = JSON.stringify(scrubEvent(payload))
    items.push(
      JSON.stringify({
        type: 'event',
        length: new TextEncoder().encode(clean).length,
      }),
      clean
    )
  }
  if (!items.length) return null
  const head = {
    event_id: text(header.event_id, 64),
    sent_at: text(header.sent_at, 64),
    dsn,
  }
  return [JSON.stringify(head), ...items].join('\n') + '\n'
}

// The body as text, or null past max bytes. Stops reading at the cap, so a
// report without content-length cannot make the Worker read a large body.
async function readCapped(
  request: Request,
  max: number
): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

async function forward(target: Dsn, envelope: string, fetcher: typeof fetch) {
  return fetcher(`https://${target.host}/api/${target.projectId}/envelope/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-sentry-envelope' },
    body: envelope,
  })
}

// POST /api/errors. The caller has checked the Access sign-in.
export async function handleErrorReport(
  request: Request,
  env: ErrorsEnv,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405 })
  if (
    !env.CONSOLE_ORIGIN ||
    request.headers.get('origin') !== env.CONSOLE_ORIGIN
  )
    return new Response(null, { status: 403 })
  const length = Number(request.headers.get('content-length') ?? '0')
  if (!Number.isFinite(length) || length > MAX_REPORT)
    return new Response(null, { status: 413 })
  const target = parseDsn(env.SENTRY_DSN)
  if (!target) return new Response(null, { status: 204 })
  const body = await readCapped(request, MAX_REPORT)
  if (body === null) return new Response(null, { status: 413 })
  const envelope = rewriteEnvelope(body, target.dsn)
  if (!envelope) return new Response(null, { status: 400 })
  const res = await forward(target, envelope, fetcher)
  return new Response(null, { status: res.ok ? 200 : 502 })
}

// One report for an error the Worker did not handle. The path only: no
// query, no headers, no body.
function workerEvent(error: unknown, path: string, now = Date.now()): Json {
  const e = error instanceof Error ? error : new Error(String(error))
  return {
    event_id: crypto.randomUUID().replace(/-/g, ''),
    timestamp: now / 1000,
    platform: 'javascript',
    level: 'error',
    logger: 'worker',
    environment: 'production',
    tags: { side: 'worker' },
    exception: {
      values: [
        {
          type: redact(e.name),
          value: redact(e.message),
          stacktrace: e.stack
            ? {
                frames: e.stack
                  .split('\n')
                  .slice(1, 30)
                  .reverse()
                  .map((l) => ({ function: redact(l.trim()) })),
              }
            : undefined,
        },
      ],
    },
    request: { url: path },
  }
}

export async function reportWorkerError(
  error: unknown,
  path: string,
  env: ErrorsEnv,
  fetcher: typeof fetch = fetch
): Promise<void> {
  await send(scrubEvent(workerEvent(error, path)), env, fetcher)
}

// A new purchase (17 Nov 2026: "I want to get a notification when
// a purchase is made"). The Worker sends one Sentry message per paid order,
// tagged notice=purchase, with its own issue per order (the fingerprint), so
// Grafana's "New purchase" rule (tofu/grafana/sentry.tf) emails the operator once
// for each. It names the plan and the Stripe mode only: no person, no
// account, no amount. Sentry is already the console's error path, so this
// adds no supplier, no key and no cost past one Sentry event per order.
export async function reportPurchase(
  order: { id: string; sku: string; live: boolean },
  env: ErrorsEnv,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const mode = order.live ? 'live' : 'test'
  await send(
    {
      event_id: crypto.randomUUID().replace(/-/g, ''),
      timestamp: Date.now() / 1000,
      platform: 'javascript',
      level: 'info',
      logger: 'worker',
      environment: 'production',
      message: `New purchase (${mode}): ${order.sku}`,
      fingerprint: ['purchase', order.id],
      tags: { side: 'worker', notice: 'purchase', plan: order.sku, mode },
    },
    env,
    fetcher
  )
}

async function send(
  body: Json,
  env: ErrorsEnv,
  fetcher: typeof fetch
): Promise<void> {
  const target = parseDsn(env.SENTRY_DSN)
  if (!target) return
  const event = JSON.stringify(body)
  const envelope =
    [
      JSON.stringify({ dsn: target.dsn, sent_at: new Date().toISOString() }),
      JSON.stringify({
        type: 'event',
        length: new TextEncoder().encode(event).length,
      }),
      event,
    ].join('\n') + '\n'
  try {
    await forward(target, envelope, fetcher)
  } catch {
    // A failed report never changes the answer the person gets.
  }
}
