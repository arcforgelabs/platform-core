import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  Archive,
  ArrowDown,
  Bot,
  FileText,
  Mail,
  MessageSquare,
  MailOpen,
  LogOut,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import { ApiError } from '@/lib/api'
import { diagnosticsTarget } from '@/lib/diagnostics-target'
import { since } from '@/lib/format'
import {
  threadPath,
  requestChannelLabel,
  type Ticket,
  type TicketState,
  useTicket,
  useTicketAction,
} from '@/lib/support-api'
import { cn } from '@/lib/utils'
import { useDrawerLayout, usePhoneHeader } from '@/hooks/use-mobile'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { QueryView } from '@/components/page'
import { ReefRpc } from '@/components/reef-rpc'
import { fileSize, useAttachment } from './attachment'
import { useReadState } from './read-state'

// What each state means to the reader: a customer, or Arc Forge staff.
const customerLabel: Record<TicketState, string> = {
  open: 'Open',
  waiting: 'Open',
  closed: 'Closed',
}
const staffLabel: Record<TicketState, string> = {
  open: 'Needs us',
  waiting: 'With customer',
  closed: 'Closed',
}

export function StateBadge({
  state,
  staff = false,
}: {
  state: TicketState

  staff?: boolean
}) {
  const yours = staff && state === 'open'
  return (
    <Badge
      className='shrink-0'
      variant={state === 'closed' ? 'outline' : yours ? 'default' : 'secondary'}
    >
      {(staff ? staffLabel : customerLabel)[state]}
    </Badge>
  )
}

const requestChannelIcons = {
  email: Mail,
  sms: MessageSquare,
  console: null,
  agent: Bot,
}

export function RequestChannel({
  channel,
  source,
}: Pick<Ticket, 'channel' | 'source'>) {
  const Icon = requestChannelIcons[channel ?? source]
  return (
    <>
      {' · '}
      <span className='inline-flex items-center gap-1 align-middle'>
        {Icon && <Icon aria-hidden='true' className='size-3 shrink-0' />}
        {requestChannelLabel({ channel, source })}
      </span>
    </>
  )
}

// OpenClaw's archive notice: a labelled rule at the end of the conversation.
function ClosedNotice({ closedBy }: Pick<Ticket, 'closedBy'>) {
  const team = closedBy?.kind === 'staff' && !/^arc forge/i.test(closedBy.name)
  const label = closedBy
    ? `Closed by ${closedBy.name}${team ? ' from Arc Forge' : ''}`
    : 'Closed'
  return (
    <div
      role='separator'
      aria-label={closedBy ? `${label}, ${since(closedBy.at)}` : label}
      className='flex items-center gap-2.5 py-4 text-xs text-muted-foreground'
    >
      <span className='h-px flex-1 bg-border' />
      <span className='max-w-[80%] text-center wrap-anywhere'>
        <span className='font-semibold tracking-wider text-foreground/80 uppercase'>
          {label}
        </span>
        {closedBy && <> · {since(closedBy.at)}</>}
      </span>
      <span className='h-px flex-1 bg-border' />
    </div>
  )
}

// One ticket in a side sheet: the messages, a reply box, close or open.
type TicketRef = Pick<Ticket, 'id' | 'account'>

export function TicketSheet({
  ticket,
  staff = false,
  onClose,
}: {
  ticket: TicketRef | null
  staff?: boolean
  onClose: () => void
}) {
  return (
    <Sheet open={!!ticket} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className='w-full overflow-y-auto sm:max-w-lg'>
        {ticket && (
          <TicketBody
            key={`${ticket.account}/${ticket.id}`}
            ticket={ticket}
            staff={staff}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

export function TicketBody({
  ticket: ref,
  actions,
  staff,
  onClose,
}: {
  ticket: TicketRef
  staff: boolean
  actions?: HTMLDivElement | null
  onClose?: () => void
}) {
  const thread = useTicket(ref, staff)
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const following = useRef(true)
  // Set by End Conversation and Reopen, used by the change that follows.
  const moveFocusRef = useRef(false)
  const [showLatest, setShowLatest] = useState(false)
  function jumpToLatest() {
    following.current = true
    setShowLatest(false)
    if (viewport) viewport.scrollTo(0, viewport.scrollHeight)
  }
  const messages = thread.data?.messages
  const inline = !!onClose
  const drawer = useDrawerLayout()
  const phone = usePhoneHeader()
  useLayoutEffect(() => {
    if (!viewport || !inline) return
    following.current = true
    let previousTop = viewport.scrollTop
    const sync = () => {
      if (following.current) viewport.scrollTo(0, viewport.scrollHeight)
      previousTop = viewport.scrollTop
      if (viewport.scrollHeight <= viewport.clientHeight) {
        following.current = true
        setShowLatest(false)
      }
    }
    const scroll = () => {
      // A scroll event from the last automatic jump can arrive after another
      // image expands. Only moving up should detach a reader from the end.
      const top = viewport.scrollTop
      if (viewport.scrollHeight - viewport.clientHeight - top <= 24)
        following.current = true
      else if (top < previousTop) following.current = false
      previousTop = top
      setShowLatest(!following.current)
    }
    sync()
    // Images may decode after the message arrives. The composer also resizes
    // the viewport when a preview is added or removed.
    const observer = new ResizeObserver(sync)
    observer.observe(viewport)
    observer.observe(viewport.firstElementChild!)
    viewport.addEventListener('scroll', scroll)
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', scroll)
    }
  }, [viewport, inline])
  const decision = useTicketAction(
    thread.data?.ticket ?? ref,
    staff,
    thread.data?.replyKeys
  )
  const unavailable =
    thread.error instanceof ApiError && [403, 404].includes(thread.error.status)
  const ticket = unavailable ? undefined : thread.data?.ticket
  const {
    unread,
    markRead,
    markUnread,
    enabled,
    isPending,
    error: readError,
    retry,
  } = useReadState(
    staff || thread.isError ? undefined : ticket,
    messages?.[messages.length - 1],
    !staff
  )
  const readLabel = unread ? 'Mark as read' : 'Mark as unread'
  const closed = ticket?.state === 'closed'
  const controls = ticket && !staff && (
    <div className='ms-auto flex items-center gap-3 text-muted-foreground'>
      {enabled && (
        <button
          type='button'
          className='rounded-md p-1.5 hover:bg-muted hover:text-foreground'
          disabled={isPending}
          aria-label={readLabel}
          title={readLabel}
          onClick={unread ? markRead : markUnread}
        >
          {unread ? <MailOpen size={18} /> : <Mail size={18} />}
        </button>
      )}
      {!closed && (
        <button
          type='button'
          className='rounded-md p-1.5 hover:bg-muted hover:text-foreground'
          aria-label='End Conversation'
          title='End Conversation'
          disabled={decision.isPending}
          onClick={() => {
            moveFocusRef.current = true
            decision.mutate(
              { state: 'closed' },
              { onError: () => (moveFocusRef.current = false) }
            )
          }}
        >
          <LogOut size={22} />
        </button>
      )}
    </div>
  )
  const Header = onClose ? 'header' : SheetHeader
  const Title = onClose ? 'h2' : SheetTitle
  const Description = onClose ? 'p' : SheetDescription
  const Container = onClose ? 'section' : 'div'
  return (
    <Container
      role={onClose ? 'dialog' : undefined}
      aria-label={onClose ? (ticket?.title ?? 'Support request') : undefined}
      className={
        onClose ? 'flex h-full min-w-0 flex-col pb-5' : 'min-w-0 overflow-auto'
      }
    >
      <Header
        className={
          onClose
            ? cn(
                'relative mx-auto flex w-full max-w-3xl flex-wrap items-center gap-1 px-4 md:px-6',
                drawer && 'pt-12'
              )
            : 'space-y-2 p-4'
        }
      >
        <Title
          className={cn(
            'font-semibold wrap-anywhere',
            onClose && (phone ? 'text-sm text-strong' : 'sr-only')
          )}
        >
          {ticket?.title ?? 'Support request'}
        </Title>
        {actions ? createPortal(controls, actions) : controls}
        {ticket && (staff || !inline) && (
          <Description className='text-sm text-muted-foreground'>
            {staff ? `Account ${ticket.account} · ` : ''}
            {ticket.box ? `Agent ${ticket.box} · ` : ''}
            Opened by {ticket.openedName}
            <RequestChannel
              channel={ticket.channel}
              source={ticket.source}
            /> · {since(ticket.created)}
          </Description>
        )}
        {onClose && drawer && (
          <Button
            className='absolute end-0 top-2'
            variant='ghost'
            size='sm'
            onClick={onClose}
          >
            Back to requests
          </Button>
        )}
      </Header>
      <div
        className={
          onClose
            ? 'flex min-h-0 flex-1 flex-col gap-3 overflow-auto pt-3 [&>[data-slot=badge]]:self-start [&>form]:mx-auto [&>form]:w-[calc(100%-2rem)] [&>form]:max-w-[45rem] md:[&>form]:w-[calc(100%-3rem)]'
            : 'space-y-4 px-4 pb-4'
        }
      >
        {readError && (
          <p role='alert' className='text-xs text-muted-foreground'>
            Could not sync read status.{' '}
            <button className='underline' onClick={retry}>
              Try again
            </button>
          </p>
        )}
        {unavailable ? (
          <p role='alert' className='text-sm text-muted-foreground'>
            This support request is unavailable.
          </p>
        ) : (
          <QueryView
            query={
              thread.isFetchNextPageError ? { ...thread, error: null } : thread
            }
            what='This ticket'
          >
            {({ ticket: live, messages }) => {
              const request = [...messages].reverse().find((m) => m.chatRequest)
              const reply = request && messages[messages.indexOf(request) + 1]
              return (
                <>
                  {staff && <StateBadge state={live.state} staff />}
                  {thread.hasNextPage && (
                    <div>
                      <Button
                        type='button'
                        variant='outline'
                        size='sm'
                        disabled={thread.isFetchingNextPage}
                        onClick={() => void thread.fetchNextPage()}
                      >
                        {thread.isFetchingNextPage
                          ? 'Loading…'
                          : 'Show earlier messages'}
                      </Button>
                      {thread.isFetchNextPageError && (
                        <p
                          role='alert'
                          className='mt-2 text-sm text-destructive'
                        >
                          Earlier messages are temporarily unavailable.
                        </p>
                      )}
                    </div>
                  )}
                  <div
                    className={inline ? 'relative min-h-28 flex-1' : 'contents'}
                  >
                    <div
                      ref={setViewport}
                      className={
                        inline
                          ? 'absolute inset-0 overflow-y-auto overscroll-contain'
                          : 'contents'
                      }
                    >
                      <ol
                        aria-label='Conversation'
                        className={
                          onClose
                            ? 'mx-auto w-full max-w-3xl space-y-6 px-4 py-3 md:px-6'
                            : 'space-y-3'
                        }
                      >
                        {messages.map((m) => (
                          <li
                            key={m.id}
                            className={cn(
                              onClose
                                ? 'max-w-[82%] text-sm leading-relaxed wrap-anywhere'
                                : 'rounded-lg border p-3 text-sm',
                              onClose &&
                                m.kind === 'customer' &&
                                'ms-auto [&>a]:ms-auto [&>div]:justify-end [&>p]:rounded-2xl [&>p]:rounded-ee-md [&>p]:bg-card [&>p]:px-4 [&>p]:py-3',
                              !onClose && m.kind === 'staff' && 'bg-muted'
                            )}
                          >
                            <div className='mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground'>
                              {m.kind === 'agent' &&
                                (m.sessionLink ? (
                                  <Badge asChild variant='outline'>
                                    <a
                                      href={m.sessionLink}
                                      target='_blank'
                                      rel='noreferrer'
                                      aria-label='Open the original OpenClaw session in a new tab'
                                    >
                                      <Bot aria-hidden='true' />
                                      Sent by OpenClaw
                                    </a>
                                  </Badge>
                                ) : (
                                  <Badge variant='outline'>
                                    <Bot aria-hidden='true' />
                                    Sent by OpenClaw
                                  </Badge>
                                ))}
                              <span>
                                {m.kind === 'staff'
                                  ? `Arc Forge support · ${m.author}`
                                  : m.author}
                                {m.originBox && ` · Box ${m.originBox}`} ·{' '}
                                {since(m.at)}
                              </span>
                            </div>
                            {m.hasImage && (
                              <a
                                href={
                                  threadPath(live, staff) +
                                  '/messages/' +
                                  m.id +
                                  '/image'
                                }
                                target='_blank'
                                rel='noopener noreferrer'
                                className='block w-fit max-w-full overflow-hidden rounded-xl [&+p]:mt-2'
                              >
                                <img
                                  loading='lazy'
                                  alt='Attached image'
                                  className='block h-auto max-h-64 w-auto max-w-full object-contain'
                                  src={
                                    threadPath(live, staff) +
                                    '/messages/' +
                                    m.id +
                                    '/image'
                                  }
                                />
                              </a>
                            )}
                            {m.file && (
                              <a
                                href={
                                  threadPath(live, staff) +
                                  '/files/' +
                                  m.file.id
                                }
                                download={m.file.name}
                                className='flex w-fit max-w-full items-center gap-2 rounded-xl border bg-card px-3 py-2 hover:bg-muted [&+p]:mt-2'
                              >
                                <FileText
                                  aria-hidden='true'
                                  className='size-4 shrink-0 text-muted-foreground'
                                />
                                <span className='min-w-0 truncate'>
                                  {m.file.name}
                                </span>
                                <span className='shrink-0 text-xs text-muted-foreground'>
                                  {fileSize(m.file.size)}
                                </span>
                              </a>
                            )}
                            {!(m.hasImage && m.body === '[Image]') &&
                              !(m.file && m.body === '[File]') && (
                                <p className='whitespace-pre-wrap'>{m.body}</p>
                              )}
                          </li>
                        ))}
                        {live.state === 'closed' && (
                          <li>
                            <ClosedNotice closedBy={live.closedBy} />
                          </li>
                        )}
                      </ol>
                    </div>
                    {inline && showLatest && (
                      <Button
                        type='button'
                        size='icon'
                        variant='outline'
                        className='absolute bottom-1 left-1/2 size-9 -translate-x-1/2 rounded-full bg-background text-muted-foreground shadow-md hover:text-foreground dark:bg-background'
                        aria-label='Jump to latest'
                        title='Jump to latest'
                        onClick={jumpToLatest}
                      >
                        <ArrowDown className='size-4' />
                      </Button>
                    )}
                  </div>
                  {!staff &&
                    live.account === diagnosticsTarget &&
                    live.box === diagnosticsTarget &&
                    live.source === 'console' &&
                    request && (
                      <>
                        <ReefRpc
                          key={request.id}
                          invite={{
                            id: request.id,
                            superseded:
                              live.state === 'closed' ||
                              messages[messages.length - 1]?.id !== request.id,
                            at: request.at,
                            declinedAt:
                              reply?.kind === 'customer' &&
                              reply.body === 'I decline this channel check.'
                                ? reply.at
                                : undefined,
                            busy: decision.isPending,
                            decline: () =>
                              decision.mutate({
                                body: 'I decline this channel check.',
                              }),
                          }}
                        />
                      </>
                    )}
                  <ReplyForm
                    onSent={jumpToLatest}
                    moveFocusRef={moveFocusRef}
                    key={live.id}
                    allowImage={!staff && !!thread.data?.replyKeys}
                    fileMax={staff ? undefined : thread.data?.fileMax}
                    ticket={live}
                    staff={staff}
                    act={decision}
                  />
                </>
              )
            }}
          </QueryView>
        )}
      </div>
    </Container>
  )
}

function ReplyForm({
  onSent,
  moveFocusRef,
  allowImage,
  fileMax,
  ticket,
  staff,
  act,
}: {
  ticket: Ticket
  staff: boolean
  onSent: () => void
  moveFocusRef: RefObject<boolean>
  allowImage: boolean
  fileMax?: number
  act: ReturnType<typeof useTicketAction>
}) {
  const [body, setBody] = useState('')
  const {
    image,
    file,
    reading,
    attach,
    preview,
    pickerButton,
    clearAttachment,
  } = useAttachment(act.isPending, fileMax)
  const run = (input: Parameters<typeof act.mutate>[0], clear = false) => {
    act.mutate(input, {
      onSuccess: () => {
        if (clear) onSent()
        if (clear) clearAttachment()
        if (clear) setBody((current) => (current === body ? '' : current))
      },
    })
  }
  const closed = ticket.state === 'closed'
  const reopen = useRef<HTMLButtonElement>(null)
  const replyBox = useRef<HTMLTextAreaElement>(null)
  const shown = useRef(closed)
  // Ending or reopening removes the button that was pressed. Move focus once,
  // for that press only, so a remote close cannot turn typing into a reopen.
  useEffect(() => {
    if (shown.current === closed || act.isPending) return
    shown.current = closed
    const move = moveFocusRef.current
    moveFocusRef.current = false
    if (move && !staff && document.activeElement === document.body)
      (closed ? reopen : replyBox).current?.focus()
  }, [closed, act.isPending, moveFocusRef, staff])
  // OpenClaw replaces the composer of an archived chat. An unsent draft stays
  // in this component and returns after a reopen.
  if (closed && !staff)
    return (
      <form
        aria-label='Closed request'
        className='flex flex-wrap items-center gap-3 rounded-2xl border bg-card px-4 py-3 text-sm'
        onSubmit={(e) => {
          e.preventDefault()
          if (act.isPending) return
          moveFocusRef.current = true
          act.mutate(
            { state: 'open' },
            { onError: () => (moveFocusRef.current = false) }
          )
        }}
      >
        <Archive
          aria-hidden='true'
          className='size-[18px] shrink-0 text-muted-foreground'
        />
        <p
          id='closed-request'
          role='status'
          className='min-w-0 flex-1 text-muted-foreground'
        >
          This request is closed. Reopen it to continue the conversation.
        </p>
        <Button
          ref={reopen}
          aria-describedby='closed-request'
          type='submit'
          size='sm'
          variant='secondary'
          disabled={act.isPending}
        >
          {act.isPending ? 'Reopening…' : 'Reopen'}
        </Button>
        {act.error && (
          <p role='alert' className='w-full text-destructive'>
            {act.error.message}
          </p>
        )}
      </form>
    )
  return (
    <form
      className={
        staff
          ? 'space-y-3'
          : 'space-y-2 rounded-2xl border bg-card p-3 focus-within:border-ring'
      }
      onSubmit={(e) => {
        e.preventDefault()
        if (!reading && !act.isPending && (body.trim() || image || file))
          run(
            {
              body: body.trim() || (file ? '[File]' : '[Image]'),
              image,
              file,
            },
            true
          )
      }}
    >
      {preview}
      <Label className={staff ? '' : 'sr-only'} htmlFor='ticket-reply'>
        Reply
      </Label>
      <Textarea
        ref={replyBox}
        onFocus={() => (moveFocusRef.current = false)}
        id='ticket-reply'
        rows={staff ? 4 : 2}
        placeholder={staff ? undefined : 'Reply to Arc Forge…'}
        className={
          staff
            ? undefined
            : 'min-h-14 resize-none border-none bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent'
        }
        onPaste={(e) => {
          const file = e.clipboardData.files[0]
          if (allowImage && file) {
            e.preventDefault()
            attach(file)
          }
        }}
        maxLength={4000}
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />

      {act.error && (
        <p role='alert' className='text-sm text-destructive'>
          {act.error.message}
        </p>
      )}
      <div className='flex flex-wrap items-center gap-2'>
        {allowImage && pickerButton}
        <Button
          className={staff ? undefined : 'order-last ms-auto rounded-full'}
          type='submit'
          disabled={
            (!body.trim() && !image && !file) || reading || act.isPending
          }
        >
          {staff
            ? 'Send to customer'
            : file && act.isPending
              ? 'Checking file…'
              : 'Send'}
        </Button>
        {staff && (
          <Button
            type='button'
            variant='outline'
            disabled={!body.trim() || act.isPending}
            onClick={() => run({ body: body.trim(), state: 'closed' }, true)}
          >
            Send and close
          </Button>
        )}
        {staff && (
          <Button
            type='button'
            variant='ghost'
            disabled={act.isPending}
            onClick={() => run({ state: closed ? 'open' : 'closed' })}
          >
            {closed ? 'Open again' : 'Close ticket'}
          </Button>
        )}
      </div>
    </form>
  )
}
