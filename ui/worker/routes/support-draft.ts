import { audit } from '../audit'
import { blockedFrom, HttpError } from '../authz'
import { platformContactIdentifier } from '../chatwoot-api'
import { parseClaws } from '../claws'
import { authorizeStaff } from '../staff'
import { BODY_MAX, getTicket, readBody } from '../support-tickets'
import { json, type Route, type RouteContext } from './context'

type Binding = {
  staffAccount: string
  agent: string
  revision: string
  mode: 'isolated-drafts'
}
// Private RPC only. The broker authenticates the provisioned agent and must
// reject stale revisions before forwarding anything to a fresh sandbox.
export interface SupportRuntime {
  bindAgent(staffAccount: string, agent: string): Promise<Binding>
  disconnect(staffAccount: string): Promise<void>
  binding(staffAccount: string): Promise<Binding | null>
  guidedDraft?(
    binding: Binding,
    input: {
      question: string
      guide: string
      conversationScope?: string
      conversation?: number
      message?: number
    }
  ): Promise<string | null>
  draft(
    binding: Binding,
    input: { scope: string; ticket: string; message: number; question: string }
  ): Promise<string | null>
}

function unavailable(): never {
  throw new HttpError(409, 'Continue with human support.')
}
async function provisioned(ctx: RouteContext, agent: unknown) {
  const matches = parseClaws(await ctx.claws.get('claws')).filter(
    (r) => r.name === agent
  )
  if (
    typeof agent !== 'string' ||
    (ctx.supportDraftBox && agent !== ctx.supportDraftBox) ||
    matches.length !== 1 ||
    matches[0].account !== ctx.staffAccount
  )
    unavailable()
  return agent
}
async function context(ctx: RouteContext, id: string) {
  if (!ctx.data || !ctx.dir) unavailable()
  const t = await getTicket(ctx.data.system(), id)
  if (
    !t ||
    t.state !== 'open' ||
    t.source !== 'console' ||
    t.channel ||
    t.originBox ||
    !(await ctx.dir.roleOf(t.account, t.openedBy)) ||
    (t.box &&
      ((await ctx.usesVersionedGrants?.(t.account)) ||
        ctx.grantPolicy ||
        (await blockedFrom(ctx.dir, t.account, t.box, t.openedBy))))
  )
    unavailable()
  if (t.box) {
    const boxes = parseClaws(await ctx.claws.get('claws')).filter(
      (r) => r.name === t.box
    )
    if (boxes.length !== 1 || boxes[0].account !== t.account) unavailable()
  }
  const db = await ctx.data.forAccount(t.account)
  const m = await db
    .prepare(
      'SELECT id,author_uid,author_kind,body FROM support_messages WHERE ticket_id=? ORDER BY at DESC,id DESC LIMIT 1'
    )
    .bind(id)
    .first<{
      id: number
      author_uid: string
      author_kind: string
      body: string
    }>()
  if (
    !m ||
    m.author_kind !== 'customer' ||
    m.author_uid !== t.openedBy ||
    !m.body.trim() ||
    m.body.length > BODY_MAX
  )
    unavailable()
  return {
    scope: await platformContactIdentifier(
      t.account,
      JSON.stringify([t.openedBy, t.box])
    ),
    ticket: id,
    message: m.id,
    question: m.body,
  }
}

export const supportDraft: Route = async (req, ctx) => {
  const admin = ctx.url.pathname === '/api/staff/high/support-agent'
  const match =
    /^\/api\/staff\/tickets\/(s[0-9a-hjkmnp-tv-z]{9})\/draft(-note)?$/.exec(
      ctx.url.pathname
    )
  const { staffAccount: account, supportRuntime: runtime } = ctx
  if (!admin && !match) return null
  if (!runtime || !account || !ctx.data) throw new HttpError(404, 'not found')
  await authorizeStaff(
    ctx.dir,
    account,
    ctx.identity,
    admin ? 'staff.support.manage' : 'staff.tickets'
  )
  if (admin) {
    if (req.method === 'DELETE') {
      await runtime.disconnect(account)
      await audit(ctx, account, 'support.agent.disconnect', account)
      return json({ connected: false })
    }
    if (req.method !== 'PUT') throw new HttpError(405, 'method not allowed')
    const body = await readBody(req, ['agent'], 'Select a staff agent.')
    const agent = await provisioned(ctx, body.agent)
    const b = await runtime.bindAgent(account, agent)
    if (
      b.staffAccount !== account ||
      b.agent !== agent ||
      b.mode !== 'isolated-drafts' ||
      !b.revision
    )
      unavailable()
    await audit(ctx, account, 'support.agent.connect', agent)
    return json({ connected: true, agent })
  }
  if (!match || req.method !== 'POST')
    throw new HttpError(405, 'method not allowed')
  if (req.body) await readBody(req, [], 'No draft parameters allowed.')
  const b = await runtime.binding(account)
  if (
    !b ||
    b.staffAccount !== account ||
    b.mode !== 'isolated-drafts' ||
    !b.revision
  )
    unavailable()
  await provisioned(ctx, b.agent)
  const input = await context(ctx, match[1])
  const recheck = async () => {
    await authorizeStaff(ctx.dir, account, ctx.identity, 'staff.tickets')
    await provisioned(ctx, b.agent)
    const current = await runtime.binding(account)
    if (
      !current ||
      current.revision !== b.revision ||
      current.agent !== b.agent ||
      current.staffAccount !== account ||
      current.mode !== b.mode ||
      JSON.stringify(await context(ctx, input.ticket)) !== JSON.stringify(input)
    )
      unavailable()
  }
  if (match[2]) {
    const portal = ctx.draftPortal
    const desk = ctx.chatwootClaims?.()
    if (!portal || !desk?.provision || !runtime.guidedDraft) unavailable()
    const db = ctx.data.system()
    const lookup = () =>
      db
        .prepare(
          `SELECT l.conversation_id,l.contact_id,d.remote_message_id,t.account_id,t.opened_by
      FROM support_chatwoot_links l JOIN support_tickets t ON t.id=l.ticket_id
      JOIN support_messages m ON m.ticket_id=t.id JOIN support_chatwoot_delivery d ON d.message_id=m.id
      WHERE t.id=? AND m.id=? AND l.account_id=? AND l.inbox_id=? AND l.destination_blocked=0
      AND m.image_data IS NULL AND d.remote_message_id IS NOT NULL AND d.draft_attempted_at IS NULL`
        )
        .bind(input.ticket, input.message, desk.accountId, desk.platformInboxId)
        .first<{
          conversation_id: number
          contact_id: number
          remote_message_id: number
          account_id: string
          opened_by: string
        }>()
    const row = await lookup()
    if (!row) unavailable()
    const link = {
      accountId: desk.accountId,
      inboxId: desk.platformInboxId,
      conversationId: row.conversation_id,
      contactId: row.contact_id,
      expectedIdentifier: await platformContactIdentifier(
        row.account_id,
        row.opened_by
      ),
    }
    const guide = () =>
      desk.reader.publishedGuide(portal.slug, portal.locale, input.question)
    try {
      await desk.reader.checkDraft(link, row.remote_message_id, input.question)
      const article = await guide()
      if (!article) unavailable()
      await recheck()
      const draft = await runtime.guidedDraft(b, {
        question: input.question,
        guide: article.text,
        // Bind continuity to the verified opener, account, box, ticket and desk destination.
        // Neither a caller-provided session key nor the conversation number alone is sufficient.
        conversationScope: await platformContactIdentifier(
          input.scope,
          JSON.stringify([
            input.ticket,
            link.accountId,
            link.inboxId,
            link.conversationId,
            link.contactId,
          ])
        ),
        conversation: row.conversation_id,
        message: row.remote_message_id,
      })
      if (
        typeof draft !== 'string' ||
        !draft.trim() ||
        draft.length > BODY_MAX ||
        JSON.stringify(await guide()) !== JSON.stringify(article)
      )
        unavailable()
      const id = await desk.reader.privateDraft(
        link,
        row.remote_message_id,
        input.question,
        'Draft for staff review\n\n' +
          draft.trim() +
          '\n\nHelp Center: ' +
          article.url,
        async () => {
          await recheck()
          if (JSON.stringify(await lookup()) !== JSON.stringify(row))
            return false
          // Keep the reservation on timeout. A retry could duplicate a private note.
          const claim = await db
            .prepare(
              `UPDATE support_chatwoot_delivery SET draft_attempted_at=?
            WHERE message_id=? AND remote_message_id=? AND draft_attempted_at IS NULL
            AND EXISTS(SELECT 1 FROM support_chatwoot_links WHERE ticket_id=? AND account_id=? AND inbox_id=? AND conversation_id=? AND contact_id=? AND destination_blocked=0)
            AND ?=(SELECT id FROM support_messages WHERE ticket_id=? ORDER BY at DESC,id DESC LIMIT 1)`
            )
            .bind(
              Date.now(),
              input.message,
              row.remote_message_id,
              input.ticket,
              link.accountId,
              link.inboxId,
              link.conversationId,
              link.contactId,
              input.message,
              input.ticket
            )
            .run()
          return claim.meta.changes === 1
        }
      )
      await db
        .prepare(
          'UPDATE support_chatwoot_delivery SET draft_note_id=? WHERE message_id=?'
        )
        .bind(id, input.message)
        .run()
      return json({ privateNote: id, message: input.message })
    } catch (error) {
      if (error instanceof HttpError) throw error
      return json(
        { error: 'Check the Chatwoot conversation before continuing.' },
        502
      )
    }
  }
  const draft = await runtime.draft(b, input)
  if (typeof draft !== 'string' || !draft.trim() || draft.length > BODY_MAX)
    unavailable()
  await recheck()
  return json({ draft, message: input.message })
}
