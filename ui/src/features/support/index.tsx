import { useEffect, useRef, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { ListFilter, MessagesSquare, Pin, Search } from 'lucide-react'
import { ApiError, getJson, useMe } from '@/lib/api'
import { since } from '@/lib/format'
import { matches } from '@/lib/search'
import {
  requestChannelLabel,
  type Ticket,
  type TicketThread,
  threadPath,
  useTicket,
  useTickets,
} from '@/lib/support-api'
import { usePhoneHeader } from '@/hooks/use-mobile'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useSidebar } from '@/components/ui/sidebar'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { useSectionHeading } from '@/components/layout/section-panel'
import { useOrganisation } from '@/components/layout/use-organisation'
import { QueryView } from '@/components/page'
import { ClaimRequest } from './claim-request'
import { DetailsToggle, RequestDetails } from './details'
import { NewRequest, RequestComposer } from './new-request'
import { usePins } from './pins'
import { isUnread, useReadState } from './read-state'
import { RequestActions } from './request-actions'
import { RequestChannel, StateBadge, TicketBody } from './ticket'

const route = getRouteApi('/_authenticated/support')

export function Support() {
  const { requested: account, active } = useOrganisation()
  return (
    <SupportWorkspace
      key={active?.id ?? account}
      account={account ?? active?.id}
    />
  )
}
export function Requests({
  header,
  account,
  ticket,
  onSelect,
}: {
  header?: (filter: React.ReactNode) => React.ReactNode
  account: string
  ticket?: string
  onSelect?: () => void
}) {
  const navigate = route.useNavigate()
  const query = useTickets(account)
  const me = useMe()
  const { pinned } = usePins(account)
  // Restore pins outside the loaded list without pulling every page or marking messages read.
  const older = useQueries({
    queries: pinned
      .filter(
        (id) => query.hasNextPage && !query.data?.some((t) => t.id === id)
      )
      .map((id) => ({
        queryKey: ['ticket', id, account, 'pin', me.data?.uid],
        retry: false,
        queryFn: async () => {
          const { ticket: t, messages } = await getJson<TicketThread>(
            threadPath({ account, id }, false)
          )
          if (t.id !== id || t.account !== account) return null
          return { ...t, latest: messages[messages.length - 1] }
        },
      })),
  })

  const selected = me.data?.accounts?.find((entry) => entry.id === account)
  const [search, setSearch] = useState('')

  const [filter, setFilter] = useState<'All' | 'Open' | 'Closed'>('Open')
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const filtered = !!search.trim() || filter !== 'Open'
  const toggle = (
    <Button
      ref={trigger}
      type='button'
      variant='ghost'
      size='icon'
      className='relative size-8 text-muted-foreground aria-expanded:bg-accent'
      aria-label='Filter requests'
      title='Filter requests'
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      <ListFilter aria-hidden className='size-4' />
      {filtered && (
        <span className='absolute end-1 top-1 size-1.5 rounded-full bg-primary' />
      )}
    </Button>
  )
  return (
    <>
      {header ? (
        header(toggle)
      ) : (
        <div className='flex items-center gap-0.5 px-1'>
          <h2 className='me-auto text-sm font-semibold'>Requests</h2>
          {toggle}
          <NewRequest account={account} />
        </div>
      )}
      <div className='space-y-3 pt-1'>
        {me.data?.supportClaims && selected && (
          <ClaimRequest
            key={selected.id}
            account={selected.id}
            accountName={selected.name}
            onClaim={(id) => {
              onSelect?.()
              void navigate({ to: '/support', search: { account, ticket: id } })
            }}
          />
        )}
        {expanded && (
          <div
            className='space-y-2 py-1'
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                setExpanded(false)
                trigger.current?.focus()
              }
            }}
          >
            <div className='relative'>
              <Search className='absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' />
              <Input
                className='ps-9 shadow-none'
                type='search'
                autoFocus
                aria-label='Search requests'
                placeholder='Search requests...'
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className='flex gap-1 rounded-lg bg-background p-1'>
              {(['All', 'Open', 'Closed'] as const).map((value) => (
                <button
                  type='button'
                  className='flex-1 rounded-md py-1 text-xs aria-pressed:bg-muted aria-pressed:shadow-sm'
                  key={value}
                  aria-pressed={value === filter}
                  onClick={() => setFilter(value)}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>
        )}
        <QueryView query={query} what='The support list'>
          {(tickets) => {
            const all = [
              ...tickets,
              ...older.flatMap((q) => (q.data && !q.isError ? [q.data] : [])),
            ]
            const shown = all.filter(
              (t) =>
                (filter === 'All' ||
                  (!filtered && pinned.includes(t.id)) ||
                  (t.state === 'closed') === (filter === 'Closed')) &&
                matches(
                  search,
                  t.title,
                  t.latest?.body ?? '',
                  t.box ?? '',
                  t.openedName,
                  requestChannelLabel(t),
                  t.channel ?? ''
                )
            )
            const rows = [
              ...pinned.flatMap((id) => shown.filter((t) => t.id === id)),
              ...shown.filter((t) => !pinned.includes(t.id)),
            ]
            return rows.length ? (
              <ul>
                {rows.map((t) => (
                  <ConversationRow
                    key={t.id}
                    t={t}
                    pinned={pinned.includes(t.id)}
                    selected={ticket === t.id}
                    open={() => {
                      onSelect?.()
                    }}
                  />
                ))}
              </ul>
            ) : (
              <p role='status' className='p-4 text-sm text-muted-foreground'>
                {search
                  ? 'No matching requests.'
                  : filter === 'Open'
                    ? 'No open requests'
                    : 'No requests to show.'}
              </p>
            )
          }}
        </QueryView>
        {query.hasNextPage && (
          <button
            type='button'
            className='w-full rounded-lg border p-2 text-sm'
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage
              ? 'Loading requests...'
              : 'Show earlier requests'}
          </button>
        )}
      </div>
    </>
  )
}
function ConversationRow({
  pinned,
  t,
  selected,
  open,
}: {
  pinned?: boolean
  t: Ticket
  selected: boolean
  open: (ticket: Ticket) => void
}) {
  const unread = isUnread(t)
  const { markRead } = useReadState(selected ? t : undefined)
  return (
    <li>
      <Link
        to='/support'
        search={{ account: t.account, ticket: t.id }}
        activeProps={{ 'aria-current': 'page' }}
        aria-current={selected ? 'true' : undefined}
        className='block w-full space-y-1.5 rounded-lg px-3 py-2.5 text-start transition-colors hover:bg-muted aria-[current]:bg-foreground/[0.08] aria-[current]:inset-ring aria-[current]:inset-ring-foreground/10'
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
          if (selected && unread) markRead()
          open(t)
        }}
      >
        <span className='flex items-start justify-between gap-2'>
          {pinned && (
            <Pin
              aria-label='Pinned'
              className='mt-1 size-3.5 shrink-0 fill-current text-muted-foreground'
            />
          )}
          <span className='me-auto line-clamp-2 text-sm font-medium wrap-anywhere'>
            {t.title}
          </span>
          <time
            className='mt-0.5 shrink-0 text-xs text-muted-foreground'
            dateTime={t.updated}
            title={new Date(t.updated).toLocaleString()}
          >
            {since(t.updated)}
          </time>
        </span>
        <span className='flex items-center gap-2 text-xs text-muted-foreground'>
          {unread && (
            <span className='size-1.5 shrink-0 rounded-full bg-primary'>
              <span className='sr-only'>Unread</span>
            </span>
          )}
          <span className='truncate'>{t.latest?.body}</span>
        </span>
      </Link>
    </li>
  )
}
function SupportWorkspace({ account }: { account?: string }) {
  const {
    ticket: requested,
    compose: explicit,
    agent,
    requests,
  } = route.useSearch()
  const navigate = route.useNavigate()
  const phone = usePhoneHeader()
  const { isMobile } = useSidebar()
  const selected = useOrganisation().active
  const viewer = useMe().data?.uid
  const key =
    viewer && account && selected?.id === account
      ? 'support:last:' + viewer + ':' + account
      : undefined
  const listOnly = isMobile && requests
  let remembered: string | undefined
  if (key && !explicit && !requested && !listOnly) {
    try {
      const stored = localStorage.getItem(key)
      if (stored && /^s[0-9a-hjkmnp-tv-z]{9}$/.test(stored)) remembered = stored
    } catch {
      /* Browser storage is optional. */
    }
  }
  const ticket = account ? (requested ?? remembered) : undefined
  const compose = !ticket && !listOnly
  const thread = useTicket(account && ticket ? { account, id: ticket } : null)
  const current = thread.isError ? undefined : thread.data?.ticket
  const subject =
    current && current.account === account && current.id === ticket
      ? current.title
      : undefined
  useEffect(() => {
    if (!key || !ticket) return
    if (subject !== undefined) {
      try {
        localStorage.setItem(key, ticket)
      } catch {
        /* Storage disabled. */
      }
      if (remembered)
        void navigate({ search: { account, ticket }, replace: true })
    } else if (
      thread.error instanceof ApiError &&
      [403, 404].includes(thread.error.status)
    ) {
      try {
        if (localStorage.getItem(key) === ticket) localStorage.removeItem(key)
      } catch {
        /* Storage disabled. */
      }
      if (remembered)
        void navigate({ search: { account, compose: true }, replace: true })
    }
  }, [key, account, ticket, remembered, subject, thread.error, navigate])
  const [details, setDetails] = useState(false)
  const detailProps =
    subject && thread.data && !compose
      ? {
          thread: thread.data,
          earlier: thread.hasNextPage,
          open: details,
          toggle: setDetails,
        }
      : undefined
  const menu =
    !compose && subject && current ? (
      <RequestActions
        key={account + '/' + current.id}
        ticket={current}
        latest={thread.data?.messages.slice(-1)[0]}
        details={details}
        toggleDetails={() => setDetails(!details)}
      />
    ) : null
  const heading = useSectionHeading('Support')
  const cancel = isMobile && compose && (
    <Button asChild size='icon' variant='ghost'>
      <Link
        to='/support'
        search={{ account, requests: true }}
        aria-label='View requests'
      >
        <MessagesSquare />
      </Link>
    </Button>
  )
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  const close = () =>
    void navigate({ search: { account, requests: true }, replace: true })
  return (
    <div className='flex min-h-0 min-w-0 flex-1 flex-col'>
      <div
        className={
          phone
            ? 'relative shrink-0'
            : 'flex min-h-11 shrink-0 items-center justify-between gap-2 ps-4 pe-2'
        }
      >
        <Header title={compose ? 'New request' : subject || 'Support'}>
          {cancel}
          {phone && menu}
          {phone && detailProps && <DetailsToggle {...detailProps} />}
        </Header>
        {!phone && (
          <h1
            className={
              subject
                ? 'truncate text-sm font-medium'
                : (heading ?? 'text-sm font-medium')
            }
          >
            {compose ? 'New request' : subject || 'Support'}
          </h1>
        )}
        {!phone && menu}
        <div className='ms-auto flex shrink-0 items-center gap-1'>
          {!phone && <div ref={setActions} />}
          {!phone && cancel}
          {!phone && detailProps && <DetailsToggle {...detailProps} />}
        </div>
      </div>
      <Main fixed fluid className='p-0 md:p-0'>
        <div className='@container/chat relative flex min-h-0 flex-1 overflow-hidden'>
          {isMobile && selected && !ticket && !compose && (
            <aside aria-label='Requests' className='w-full overflow-auto p-3'>
              <Requests account={selected.id} />
            </aside>
          )}
          <div
            className={`min-w-0 flex-1 overflow-auto ${!ticket && !compose ? (isMobile ? 'hidden' : 'grid place-items-center') : ''}`}
          >
            {compose ? (
              <RequestComposer
                key={agent}
                initialAgent={agent}
                account={account ?? selected?.id}
                done={(id, account) =>
                  void navigate({
                    search: { account, ticket: id },
                    replace: true,
                  })
                }
              />
            ) : account && ticket ? (
              <TicketBody
                key={account + '/' + ticket}
                ticket={{ account, id: ticket }}
                staff={false}
                actions={actions}
                onClose={close}
              />
            ) : null}
          </div>
          {detailProps && (
            <RequestDetails
              {...detailProps}
              busy={thread.isFetching}
              refresh={() => void thread.refetch()}
            />
          )}
        </div>
      </Main>
    </div>
  )
}

export function TicketTable({
  tickets,
  onOpen,
  staff = false,
}: {
  tickets: Ticket[]
  onOpen: (t: Ticket) => void
  staff?: boolean
}) {
  return (
    <div className='rounded-lg border bg-card'>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className='ps-4'>Request</TableHead>
            <TableHead className='max-sm:hidden'>
              {staff ? 'Account' : 'Agent'}
            </TableHead>
            <TableHead className='max-sm:hidden'>Updated</TableHead>
            <TableHead className='pe-4 text-end'>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tickets.map((t) => {
            const where = staff ? t.account : (t.box ?? 'Account')
            return (
              <TableRow key={t.id}>
                <TableCell className='ps-4'>
                  <button
                    type='button'
                    onClick={() => onOpen(t)}
                    className='min-h-11 cursor-pointer rounded-sm text-start font-medium whitespace-normal outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                  >
                    <span className='block'>{t.title}</span>
                    <span className='block text-xs font-normal text-muted-foreground'>
                      {t.openedName}
                      <RequestChannel channel={t.channel} source={t.source} />
                      <span className='sm:hidden'>
                        {' '}
                        · {where} · {since(t.updated)}
                      </span>
                    </span>
                  </button>
                </TableCell>
                <TableCell className='text-muted-foreground max-sm:hidden'>
                  {where}
                </TableCell>
                <TableCell className='text-muted-foreground max-sm:hidden'>
                  {since(t.updated)}
                </TableCell>
                <TableCell className='pe-4 text-end'>
                  <StateBadge state={t.state} staff={staff} />
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
