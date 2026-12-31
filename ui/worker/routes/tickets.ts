// Support tickets (support-tickets.ts holds the store).
//
// Customer, any role in the account (authz.ts: support.tickets):
//   GET  /api/accounts/:id/tickets                  -> {tickets, role}
//   POST /api/accounts/:id/tickets  {title?, body, box?}
//   GET  /api/accounts/:id/tickets/:t               -> {ticket, messages}
//   POST /api/accounts/:id/tickets/:t/messages  {body}
//   POST /api/accounts/:id/tickets/:t/files  multipart body, requestId, file
//   GET  /api/accounts/:id/tickets/:t/files/:f      -> the file, to save
//   PUT  /api/accounts/:id/tickets/:t  {state: 'open' | 'closed'}
//   PUT  /api/accounts/:id/tickets/:t  {box: <box ID> | null}  Owner, Admin
// A User sees and answers only the tickets they opened. A ticket for, or
// opened by, a box the person is blocked from is gone for them, as the box
// is.
//
// Staff, Admin or Support (staff.ts: staff.tickets):
//   GET  /api/staff/tickets?state=open|waiting|closed  -> {tickets}
//   GET  /api/staff/tickets/:t                      -> {ticket, messages}
//   GET  /api/staff/tickets/:t/files/:f             -> the file, to save
//   POST /api/staff/tickets/:t/messages  {body, state?}
//   PUT  /api/staff/tickets/:t  {state} or {box: <box ID> | null}
// Each staff change is also written to the customer's audit list.
import { supportTitle, type TitleModel } from '../account/support-title'
import { audit } from '../audit'
import { authorize, blockedFrom, blockedPath, HttpError } from '../authz'
import {
  ChatwootApiError,
  readLinkedChatwootConversation,
  platformContactIdentifier,
} from '../chatwoot-api'
import { claimChatwootTicket, issueChatwootClaim } from '../chatwoot-claims'
import {
  listChatwootRecovery,
  retryChatwootSend,
  provisionStatus,
} from '../chatwoot-recovery'
import { parseClaws } from '../claws'
import type { ConsoleDb } from '../db'
import { installation } from '../installation'
import { invitation } from '../reef-chat'
import { authorizeStaff } from '../staff'
import {
  acceptsFiles,
  checkFile,
  FILE_MAX,
  readFile,
  sendFile,
  takesFiles,
  withFiles,
} from '../support-files'
import { decodeImage, readImage } from '../support-image'
import { setReceipt, withReceipts } from '../support-read'
import {
  BODY_MAX,
  createTicket,
  creationReceipt,
  customerReply,
  acceptsReplyKeys,
  acceptsCreationKeys,
  getTicket,
  listTickets,
  readBody,
  reply,
  renameTicket,
  setBox,
  setState,
  updateCustomerState,
  STATES,
  text,
  type Ticket,
  ticketMessageSession,
  ticketMessagePage,
  type TicketState,
  TITLE_MAX,
} from '../support-tickets'
import { json, type Route, type RouteContext } from './context'
import { supportDraft } from './support-draft'

const T = 's[0-9a-hjkmnp-tv-z]{9}'
const TAIL = `(?:/(${T})(/messages(?:/([1-9][0-9]{0,15})/(?:session|image))?)?)?$`
const ACCOUNT = new RegExp(
  `^/api/accounts/(c[0-9a-hjkmnp-tv-z]{5})/tickets${TAIL}`
)
const STAFF = new RegExp(`^/api/staff/tickets${TAIL}`)
const FILES =
  /^(.*)\/files(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/
const CLAIM = /^\/api\/accounts\/(c[0-9a-hjkmnp-tv-z]{5})\/tickets\/claim$/
const BOX_ID = /^[bc][0-9a-hjkmnp-tv-z]{5}$/
const PICK_BOX = "Pick one of the account's agents, or none."

// The box a request names, checked to be one of the account's boxes; null
// for none.
async function accountBox(
  ctx: RouteContext,
  account: string,
  value: unknown
): Promise<string | null> {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !BOX_ID.test(value))
    throw new HttpError(400, PICK_BOX)
  const record = parseClaws(await ctx.claws.get('claws')).find(
    (r) => r.name === value && r.account === account
  )
  if (!record) throw new HttpError(400, PICK_BOX)
  return record.name
}

export const handleTickets: Route = async (request, ctx) => {
  const path = ctx.url.pathname
  const draft = await supportDraft(request, ctx)
  if (draft) return draft
  const claim = CLAIM.exec(path)
  if (path === '/api/staff/tickets/chatwoot-recovery') {
    try {
      return await recoveryRoute(request, ctx)
    } catch (error) {
      if (error instanceof ChatwootApiError)
        return json({ error: 'Support inbox is temporarily unavailable.' }, 502)
      throw error
    }
  }
  if (claim || path === '/api/staff/tickets/issue-claim') {
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405)
    try {
      return claim
        ? await claimRoute(request, ctx, claim[1])
        : await issueClaimRoute(request, ctx)
    } catch (error) {
      if (error instanceof ChatwootApiError)
        return json({ error: 'Support inbox is temporarily unavailable.' }, 502)
      throw error
    }
  }
  const files = FILES.exec(path)
  if (files) return fileRoute(request, ctx, files[1], files[2])
  const staff = STAFF.exec(path)
  if (staff) return staffRoute(request, ctx, staff[1], !!staff[2], staff[3])
  const receipt = path.endsWith('/read')
  const m = ACCOUNT.exec(receipt ? path.slice(0, -5) : path)
  if (receipt && (!m?.[2] || m[3])) return null
  if (!m) return null
  return customerRoute(request, ctx, m[1], m[2], !!m[3], m[4], receipt)
}

// Files share the ticket's own access checks, so that each upload and each
// download runs them again.
async function fileRoute(
  request: Request,
  ctx: RouteContext,
  path: string,
  id: string | undefined
) {
  const staff = STAFF.exec(path)
  const m = ACCOUNT.exec(path)
  const file = { id }
  if (staff?.[1] && !staff[2])
    return staffRoute(request, ctx, staff[1], false, undefined, file)
  if (m?.[2] && !m[3])
    return customerRoute(
      request,
      ctx,
      m[1],
      m[2],
      false,
      undefined,
      false,
      file
    )
  return null
}

const filesOn = (ctx: RouteContext) => {
  const files = ctx.supportFiles
  const desk = ctx.syncStatusInChatwoot ? ctx.chatwootClaims?.() : undefined
  return files && desk && ctx.data
    ? { files, desk, db: ctx.data.system() }
    : undefined
}

// Adds the files to a page of messages, and tells the customer's page whether
// this ticket takes a new one.
async function threadFiles(
  ctx: RouteContext,
  ticket: Ticket,
  page: Awaited<ReturnType<typeof ticketMessagePage>>,
  mayUpload = false
) {
  const on = filesOn(ctx)
  if (!on || !(await acceptsFiles(on.db))) return page
  return {
    ...page,
    messages: await withFiles(on.db, ticket.id, page.messages),
    ...(mayUpload && (await takesFiles(on.db, on.desk, ticket))
      ? { fileMax: FILE_MAX }
      : {}),
  }
}

async function downloadFile(
  request: Request,
  ctx: RouteContext,
  ticket: Ticket,
  id: string
) {
  if (request.method !== 'GET')
    return json({ error: 'method not allowed' }, 405)
  const on = filesOn(ctx)
  if (!on) throw new HttpError(404, 'not found')
  return readFile(on.db, on.desk, on.files, ticket, id)
}

async function uploadFile(
  request: Request,
  ctx: RouteContext,
  ticket: Ticket,
  uid: string
) {
  if (request.method !== 'POST')
    return json({ error: 'method not allowed' }, 405)
  const on = filesOn(ctx)
  if (!on || !(await takesFiles(on.db, on.desk, ticket)))
    throw new HttpError(404, 'not found')
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    throw new HttpError(400, 'Invalid attachment.')
  }
  const requestId = form.get('requestId')
  const body = form.get('body')
  const file = form.get('file')
  if (
    [...form.keys()].sort().join() !== 'body,file,requestId' ||
    typeof requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{16,80}$/.test(requestId) ||
    !file ||
    typeof file === 'string' ||
    typeof body !== 'string'
  )
    throw new HttpError(400, 'Invalid attachment.')
  const messageId = await sendFile(on.db, on.desk, on.files, ticket, {
    by: uid,
    name: ctx.identity.name || 'Customer',
    // A form sends each line break as two characters.
    body: text(body.replace(/\r\n/g, '\n'), BODY_MAX, 'a reply'),
    file: await checkFile(file),
    requestId,
    syncStatusInChatwoot: ctx.syncStatusInChatwoot,
  })
  return messageId === null
    ? json({ error: 'conflict' }, 409)
    : json({ ok: true, messageId }, 201)
}

async function recoveryRoute(request: Request, ctx: RouteContext) {
  await authorizeStaff(ctx.dir, ctx.staffAccount, ctx.identity, 'staff.tickets')
  const query = ctx.url.searchParams
  if (
    request.method === 'GET' &&
    (query.has('ticket') || query.has('account'))
  ) {
    const ticket = query.get('ticket') ?? ''
    const account = query.get('account') ?? ''
    if (
      !ctx.data ||
      !/^s[0-9a-hjkmnp-tv-z]{9}$/.test(ticket) ||
      !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(account)
    )
      throw new HttpError(404, 'not found')
    return json({
      provisionConfigured: ctx.provisionInChatwoot === true,
      ...(await provisionStatus(ctx.data.system(), account, ticket)),
    })
  }
  const desk = ctx.chatwootClaims?.()
  if (!ctx.data || !desk)
    throw new HttpError(404, 'Support inbox is not connected.')
  const db = ctx.data.system()
  if (request.method === 'GET') {
    return json({
      accountId: desk.accountId,
      sends: await listChatwootRecovery(db, desk),
    })
  }
  if (request.method !== 'POST')
    return json({ error: 'method not allowed' }, 405)
  const body = await readBody(
    request,
    ['kind', 'id', 'attemptedAt', 'checked'],
    'Select a send to review.'
  )
  if (body.checked !== true)
    throw new HttpError(
      400,
      'Check the conversation in Chatwoot before retrying.'
    )
  return json({
    result: await retryChatwootSend(
      db,
      desk,
      body.kind,
      body.id,
      body.attemptedAt
    ),
  })
}

async function issueClaimRoute(request: Request, ctx: RouteContext) {
  await authorizeStaff(ctx.dir, ctx.staffAccount, ctx.identity, 'staff.tickets')
  const desk = ctx.chatwootClaims?.()
  if (!ctx.data || !desk)
    throw new HttpError(404, 'Support inbox is not connected.')
  const body = await readBody(
    request,
    ['accountId', 'inboxId', 'conversationId'],
    'Send the Chatwoot conversation.'
  )
  const { accountId, inboxId, conversationId } = body
  if (
    typeof conversationId !== 'number' ||
    !Number.isSafeInteger(conversationId) ||
    conversationId < 1 ||
    (inboxId !== undefined &&
      (typeof inboxId !== 'number' ||
        !Number.isSafeInteger(inboxId) ||
        inboxId < 1)) ||
    (accountId !== undefined && accountId !== desk.accountId) ||
    (inboxId === undefined && accountId !== desk.accountId)
  )
    throw new HttpError(
      400,
      'Enter a conversation from the connected Chatwoot account.'
    )
  const issued = await issueChatwootClaim(ctx.data.system(), desk.reader, {
    accountId: desk.accountId,
    inboxId,
    conversationId,
  })
  return json(issued, 201)
}

async function claimRoute(
  request: Request,
  ctx: RouteContext,
  account: string
) {
  if (!ctx.dir || !ctx.data) throw new HttpError(404, 'not found')
  const uid = ctx.identity.uid
  if (!uid) throw new HttpError(404, 'not found')
  await authorize(ctx.dir, ctx.identity, account, 'support.tickets')
  const desk = ctx.chatwootClaims?.()
  if (!desk) throw new HttpError(404, 'Support inbox is not connected.')
  const body = await readBody(request, ['code'], 'Send a support code.')
  if (typeof body.code !== 'string' || body.code.length > 64)
    throw new HttpError(400, 'Enter a support code.')
  // The code is scoped to one external conversation and must be looked up
  // before any Platform account ID exists on its row.
  const ticket = await claimChatwootTicket(ctx.data.system(), desk.reader, {
    code: body.code,
    account,
    uid,
    name: ctx.identity.name || 'Customer',
  })
  await audit(ctx, account, 'support.claim', ticket.id)
  return json({ ticket }, 201)
}

async function openTicketSession(
  request: Request,
  ctx: RouteContext,
  db: ConsoleDb,
  ticket: Ticket,
  messageId: string,
  maySeeBox: (box: string) => boolean | Promise<boolean>
) {
  if (request.method !== 'GET')
    return json({ error: 'method not allowed' }, 405)
  const origin = await ticketMessageSession(db, ticket.id, Number(messageId))
  if (!origin || !(await maySeeBox(origin.box)))
    throw new HttpError(404, 'not found')
  const box = parseClaws(await ctx.claws.get('claws')).find(
    (r) => r.name === origin.box && r.account === ticket.account
  )
  if (!box) throw new HttpError(404, 'not found')
  const destination = new URL('/plugin', `https://${box.hostname}`)
  destination.searchParams.set('plugin', 'arcforgelabs-connector')
  destination.searchParams.set('id', 'support-session')
  destination.searchParams.set('p.agent', origin.agent)
  destination.searchParams.set('p.session', origin.session)
  destination.searchParams.set('p.revision', origin.revision)
  return new Response(null, {
    status: 302,
    headers: {
      Location: destination.href,
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

async function customerRoute(
  request: Request,
  ctx: RouteContext & { titleModel?: TitleModel },
  account: string,
  ticketId: string | undefined,
  messages: boolean,
  sessionMessageId?: string,
  receipt = false,
  file?: { id?: string }
): Promise<Response> {
  if (!ctx.dir || !ctx.data) return json({ error: 'not connected' }, 404)
  const role = await authorize(
    ctx.dir,
    ctx.identity,
    account,
    'support.tickets'
  )
  const uid = ctx.identity.uid
  const db = await ctx.data.forAccount(account)
  // Owners see every box; others lose the boxes they are blocked from.
  const blocked = new Map<string, Promise<boolean>>()
  let groupPaths: Promise<ReadonlySet<string>> | undefined
  const hidden = async (box: string | null) => {
    if (!box || role === 'owner') return false
    if (uid && ctx.dir?.memberGroupPaths) {
      groupPaths ??= ctx.dir.memberGroupPaths(account, uid)
      return (await groupPaths).has(`/${blockedPath(box)}`)
    }
    const check = blocked.get(box) ?? blockedFrom(ctx.dir!, account, box, uid)
    blocked.set(box, check)
    return check
  }
  // An agent the person is blocked from closes a ticket without its name, as
  // on its messages.
  const attach = async (tickets: Ticket[]) =>
    withReceipts(
      ctx.data!.system(),
      uid,
      await Promise.all(
        tickets.map(async (t) => {
          if (!t.closedBy?.box) return t
          const { box, ...closedBy } = t.closedBy
          if (await hidden(box)) closedBy.name = 'OpenClaw'
          return { ...t, closedBy }
        })
      )
    )
  const gone = async (t: Ticket) =>
    (await hidden(t.box)) || (await hidden(t.originBox))
  const mayRead = async (t: Ticket) =>
    t.account === account &&
    (role !== 'member' || t.openedBy === uid) &&
    !(await gone(t))

  if (!ticketId) {
    if (request.method === 'GET') {
      const creationKeys = await acceptsCreationKeys(db)
      const cursor = ctx.url.searchParams.get('cursor')
      let after: Ticket | undefined
      if (cursor !== null) {
        if (!/^[A-Za-z0-9+/=]{1,100}$/.test(cursor))
          return json({ error: 'invalid' }, 400)
        let decoded: string
        try {
          decoded = atob(cursor)
        } catch {
          return json({ error: 'invalid' }, 400)
        }
        const previous = await getTicket(db, decoded.split('|')[0])
        if (
          !previous ||
          !(await mayRead(previous)) ||
          decoded !== previous.id + '|' + previous.updated
        )
          return json({ error: 'conflict' }, 409)
        after = previous
      }
      const tickets: Ticket[] = []
      for (;;) {
        const rows = await listTickets(
          db,
          {
            account,
            by: role === 'member' ? uid : undefined,
            after,
            includeLatest: true,
          },
          100
        )
        for (const t of rows) {
          if (await gone(t)) continue
          if (tickets.length === 200) {
            const last = tickets[199]
            return json({
              tickets: await attach(tickets),
              role,
              creationKeys,
              nextCursor: btoa(last.id + '|' + last.updated),
            })
          }
          tickets.push(t)
        }
        if (rows.length < 100)
          return json({
            tickets: await attach(tickets),
            role,
            creationKeys,
            nextCursor: null,
          })
        after = rows[rows.length - 1]
      }
    }
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405)
    const v = await readBody(
      request,
      ['title', 'body', 'box', 'requestId', 'image'],
      'send {title?, body, box?, requestId?}'
    )
    const image = v.image
    if ('image' in v) {
      if (typeof image !== 'string' || !('requestId' in v))
        throw new HttpError(400, 'Invalid attachment.')
      decodeImage(image)
      if (!(await acceptsReplyKeys(db)))
        return json({ error: 'Attachments unavailable' }, 503)
    }
    const box = await accountBox(ctx, account, v.box)
    if (await hidden(box)) throw new HttpError(400, PICK_BOX)
    const body = text(v.body, BODY_MAX, 'the details')
    const supplied = 'title' in v ? text(v.title, TITLE_MAX, 'a title') : null
    let attempt: Awaited<ReturnType<typeof creationReceipt>> | undefined
    if ('requestId' in v) {
      if (
        typeof v.requestId !== 'string' ||
        !/^[a-zA-Z0-9_-]{16,80}$/.test(v.requestId)
      )
        throw new HttpError(400, 'Invalid request ID')
      if (!(await acceptsCreationKeys(db)))
        return json({ error: 'Retry later' }, 503)
      attempt = await creationReceipt(
        db,
        account,
        uid,
        v.requestId,
        body,
        box,
        supplied,
        typeof image === 'string' ? image : undefined
      )
    }
    const replay = async () => {
      const ticket = await attempt?.lookup()
      if (!ticket) return null
      if (ticket === 'conflict') return json({ error: 'Request changed' }, 409)
      if (!(await mayRead(ticket))) throw new HttpError(404, 'not found')
      return json({ ticket: (await attach([ticket]))[0] })
    }
    const accepted = await replay()
    if (accepted) return accepted
    const title = supplied ?? (await supportTitle(body, ctx.titleModel))
    let ticket: Ticket
    try {
      ticket = await createTicket(db, {
        receipt: attempt?.receipt,
        ...(typeof image === 'string'
          ? { image, requestId: attempt?.receipt.key }
          : {}),
        account,
        box,
        originBox: null,
        title,
        body,
        by: uid,
        name: ctx.identity.name || 'Customer',
        kind: 'customer',
        provisionInChatwoot: ctx.provisionInChatwoot,
      })
    } catch (error) {
      const concurrent = await replay()
      if (concurrent) return concurrent
      throw error
    }
    await audit(ctx, account, 'support.ticket', ticket.id)
    return json({ ticket }, 201)
  }

  const ticket = await getTicket(db, ticketId)
  if (!ticket || !(await mayRead(ticket))) throw new HttpError(404, 'not found')
  if (file)
    return file.id
      ? downloadFile(request, ctx, ticket, file.id)
      : uploadFile(request, ctx, ticket, uid)
  if (receipt) {
    if (request.method !== 'PUT')
      return json({ error: 'method not allowed' }, 405)
    const v = await readBody(
      request,
      ['messageId', 'unread'],
      'Send a read position.'
    )
    if (
      typeof v.messageId !== 'number' ||
      !Number.isSafeInteger(v.messageId) ||
      v.messageId <= 0 ||
      typeof v.unread !== 'boolean'
    )
      throw new HttpError(400, 'Invalid read position.')
    return setReceipt(ctx.data.system(), ctx, ticket, v.messageId, v.unread)
  }
  const maySeeBox = async (box: string) => !(await hidden(box))
  if (sessionMessageId && ctx.url.pathname.endsWith('/image'))
    return readImage(db, ticket.id, sessionMessageId, request)
  if (sessionMessageId)
    return openTicketSession(
      request,
      ctx,
      db,
      ticket,
      sessionMessageId,
      maySeeBox
    )
  if (messages) {
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405)
    const v = await readBody(
      request,
      ['body', 'requestId', 'image'],
      'send {body, requestId?}'
    )
    if ('image' in v) {
      if (!('requestId' in v) || typeof v.image !== 'string')
        throw new HttpError(400, 'Invalid attachment.')
      decodeImage(v.image)
    }
    if ('requestId' in v) {
      if (
        typeof v.requestId !== 'string' ||
        !/^[a-zA-Z0-9_-]{16,80}$/.test(v.requestId)
      )
        throw new HttpError(400, 'Invalid request ID.')
      if (!(await acceptsReplyKeys(db)))
        return json({ error: 'Reply tracking unavailable' }, 503)
      const messageId = await customerReply(db, ticket, {
        by: uid,
        name: ctx.identity.name || 'Customer',
        body: text(v.body, BODY_MAX, 'a reply'),
        ...(typeof v.image === 'string' ? { image: v.image } : {}),
        requestId: v.requestId,
        syncStatusInChatwoot: ctx.syncStatusInChatwoot,
      })
      return messageId === null
        ? json({ error: 'conflict' }, 409)
        : json({ ok: true, messageId }, 201)
    }
    await reply(db, ticket, {
      by: uid,
      name: ctx.identity.name || 'Customer',
      kind: 'customer',
      body: text(v.body, BODY_MAX, 'a reply'),
      // A customer's reply hands the ticket back to Arc Forge.
      state: 'open',
      syncStatusInChatwoot: ctx.syncStatusInChatwoot,
    })
    return json({ ok: true }, 201)
  }
  if (request.method === 'GET') {
    const replyKeys = await acceptsReplyKeys(db)
    return json({
      ticket: (await attach([ticket]))[0],
      ...(replyKeys ? { replyKeys: true } : {}),
      ...(await threadFiles(
        ctx,
        ticket,
        await ticketMessagePage(
          db,
          ticket.id,
          maySeeBox,
          (message) => `${ctx.url.pathname}/messages/${message}/session`,
          ctx.url.searchParams.get('before')
        ),
        replyKeys
      )),
    })
  }
  if (request.method !== 'PUT')
    return json({ error: 'method not allowed' }, 405)
  const v = await readBody(
    request,
    ['state', 'box', 'expectedUpdated', 'title', 'expectedTitle'],
    'Send a status, computer or request title.'
  )
  if ('title' in v || 'expectedTitle' in v) {
    if (
      Object.keys(v).length !== 2 ||
      typeof v.expectedTitle !== 'string' ||
      !('title' in v)
    )
      throw new HttpError(400, 'Send the current and new titles.')
    const title = text(v.title, TITLE_MAX, 'a title')
    if (
      v.expectedTitle !== ticket.title ||
      !(await renameTicket(db, ticket, title))
    )
      return json({ error: 'The title changed. Refresh and try again.' }, 409)
    await audit(ctx, account, 'support.rename', ticket.id)
    // Bring the existing periodic check forward. A later recheck also covers
    // links still being provisioned or a failed scheduling attempt.
    if (ctx.syncStatusInChatwoot) {
      await ctx.data
        .system()
        .prepare(
          'UPDATE support_chatwoot_links SET reconcile_after = 0 WHERE ticket_id = ? AND destination_blocked = 0 AND destination_proof IS NULL'
        )
        .bind(ticket.id)
        .run()
        .catch(() => undefined)
    }
    return json({ ok: true })
  }
  if ('box' in v) {
    if (role === 'member' || 'state' in v || 'expectedUpdated' in v)
      throw new HttpError(403, 'forbidden')
    const box = await accountBox(ctx, account, v.box)
    if (await hidden(box)) throw new HttpError(400, PICK_BOX)
    await setBox(db, ticket.id, box)
    await audit(ctx, account, 'support.box', `${ticket.id}/${box ?? '-'}`)
    return json({ ok: true })
  }
  if (v.state !== 'open' && v.state !== 'closed')
    throw new HttpError(400, 'A customer can close or open a ticket again.')
  if (
    ('expectedUpdated' in v && v.expectedUpdated !== ticket.updated) ||
    !(await updateCustomerState(
      db,
      ticket,
      v.state,
      { by: uid, name: ctx.identity.name || 'Customer', kind: 'customer' },
      ctx.syncStatusInChatwoot
    ))
  )
    return json(
      { error: 'Refresh this request before changing its status.' },
      409
    )
  await audit(ctx, account, `support.${v.state}`, ticket.id)
  return json({ ok: true })
}

async function staffRoute(
  request: Request,
  ctx: RouteContext,
  ticketId: string | undefined,
  messages: boolean,
  sessionMessageId?: string,
  file?: { id?: string }
): Promise<Response> {
  await authorizeStaff(ctx.dir, ctx.staffAccount, ctx.identity, 'staff.tickets')
  if (!ctx.data) return json({ error: 'not connected' }, 404)
  // Staff work across accounts.
  const db = ctx.data.system()
  if (!ticketId) {
    if (request.method !== 'GET')
      return json({ error: 'method not allowed' }, 405)
    const s = ctx.url.searchParams.get('state')
    const state = STATES.find((x) => x === s)
    return json({ tickets: await listTickets(db, { state }) })
  }
  const ticket = await getTicket(db, ticketId)
  if (!ticket) throw new HttpError(404, 'not found')
  if (file) {
    if (!file.id) throw new HttpError(404, 'not found')
    return downloadFile(request, ctx, ticket, file.id)
  }
  const maySeeBox = () => true
  if (sessionMessageId && ctx.url.pathname.endsWith('/image'))
    return readImage(db, ticket.id, sessionMessageId, request)
  if (sessionMessageId)
    return openTicketSession(
      request,
      ctx,
      db,
      ticket,
      sessionMessageId,
      maySeeBox
    )
  const pickState = (value: unknown, fallback?: TicketState) => {
    if (value === undefined && fallback) return fallback
    const state = STATES.find((x) => x === value)
    if (!state) throw new HttpError(400, 'state is open, waiting or closed')
    return state
  }
  if (messages) {
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405)
    const v = await readBody(request, ['body', 'state'], 'send {body, state?}')
    const state = pickState(v.state, 'waiting')
    await reply(db, ticket, {
      by: ctx.identity.uid,
      name: ctx.identity.name || 'Arc Forge support',
      kind: 'staff',
      body: text(v.body, BODY_MAX, 'a reply'),
      state,
      syncStatusInChatwoot: ctx.syncStatusInChatwoot,
    })
    await audit(ctx, ticket.account, 'support.staff.reply', ticket.id)
    return json({ ok: true }, 201)
  }
  if (request.method === 'GET')
    return json({
      ticket,
      ...(await threadFiles(
        ctx,
        ticket,
        await ticketMessagePage(
          db,
          ticket.id,
          maySeeBox,
          (message) => `${ctx.url.pathname}/messages/${message}/session`,
          ctx.url.searchParams.get('before')
        )
      )),
    })
  if (request.method !== 'PUT')
    return json({ error: 'method not allowed' }, 405)
  const v = await readBody(request, ['state', 'box'], 'send {state} or {box}')
  if ('box' in v) {
    if ('state' in v) throw new HttpError(400, 'send {state} or {box}')
    const box = await accountBox(ctx, ticket.account, v.box)
    await setBox(db, ticket.id, box)
    await audit(
      ctx,
      ticket.account,
      'support.staff.box',
      `${ticket.id}/${box ?? '-'}`
    )
    return json({ ok: true })
  }
  const state = pickState(v.state)
  await setState(
    db,
    ticket.id,
    state,
    {
      by: ctx.identity.uid,
      name: ctx.identity.name || 'Arc Forge support',
      kind: 'staff',
    },
    undefined,
    ctx.syncStatusInChatwoot
  )
  await audit(ctx, ticket.account, `support.staff.${state}`, ticket.id)
  return json({ ok: true })
}

// A stock Chatwoot saved reply is a hint. Only the authenticated customer PUT can grant.
export async function checkChatRequest(
  db: ConsoleDb,
  ctx: RouteContext,
  id: unknown,
  previousEnd: number
) {
  const desk = ctx.chatwootClaims?.()
  if (
    !desk?.provision ||
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id < 1
  )
    return false
  const readRequest = () =>
    db
      .prepare(
        `SELECT m.ticket_id,m.chatwoot_message_id,m.body,m.at,m.author_uid
 FROM support_messages m JOIN support_tickets t ON t.id=m.ticket_id
 WHERE m.id=? AND m.author_kind='staff' AND m.chatwoot_message_id IS NOT NULL
 AND t.account_id='${installation.diagnosticsBox}' AND t.box_id='${installation.diagnosticsBox}' AND t.source='console' AND t.origin_box IS NULL
 AND t.state<>'closed' AND t.opened_by=?
 AND NOT EXISTS (SELECT 1 FROM support_messages n WHERE n.ticket_id=m.ticket_id AND (n.at,n.id)>(m.at,m.id))`
      )
      .bind(id, ctx.identity.uid)
      .first<{
        ticket_id: string
        chatwoot_message_id: number
        body: string
        at: number
        author_uid: string
      }>()
  const row = await readRequest()
  if (
    !row ||
    row.author_uid !== `chatwoot:${desk.accountId}:${desk.provision.inboxId}` ||
    row.at <= previousEnd
  )
    return false
  const match = invitation.exec(row.body)
  if (!match || row.at > Date.now() || row.at + 900000 <= Date.now())
    return false
  const ref = {
    accountId: desk.accountId,
    inboxId: desk.provision.inboxId,
    conversationId: Number(match[2]),
  }
  // Link records belong to the bridge. Narrow the lookup to the already
  // authorized ticket and contact. Never expose a system row to the caller.
  const readLink = () =>
    ctx.data
      ?.system()
      .prepare(
        `SELECT contact_id FROM support_chatwoot_links
  WHERE ticket_id=? AND account_id=? AND inbox_id=? AND conversation_id=? AND destination_blocked=0`
      )
      .bind(row.ticket_id, ref.accountId, ref.inboxId, ref.conversationId)
      .first<{ contact_id: number }>()
  const link = await readLink()
  if (!link) return false
  const page = await readLinkedChatwootConversation(desk.reader, {
    ...ref,
    contactId: link.contact_id,
    expectedIdentifier: await platformContactIdentifier(
      installation.diagnosticsBox,
      ctx.identity.uid!
    ),
  })
  if (page.state === 'closed' || page.channel !== 'Channel::Api') return false
  const msg = page.messages.find((m) => m.id === row.chatwoot_message_id)
  return (
    !!msg &&
    msg.staffName === match[1] &&
    (await readLink())?.contact_id === link.contact_id &&
    JSON.stringify(await readRequest()) === JSON.stringify(row) &&
    msg.direction === 'outgoing' &&
    msg.text === row.body &&
    Math.round(msg.createdAt * 1000) === row.at &&
    !page.messages.some((m) => m.id > msg.id) &&
    row.at + 900000 > Date.now()
  )
}
