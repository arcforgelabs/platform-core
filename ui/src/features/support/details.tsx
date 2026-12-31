import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Bot,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  RefreshCw,
  ListChecks,
  Users,
} from 'lucide-react'
import { useMe } from '@/lib/api'
import { initials, since } from '@/lib/format'
import { type TicketThread, requestChannelLabel } from '@/lib/support-api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@/components/ui/popover'
import { ArcForgeMark } from '@/components/arc-forge-mark'

type SupportSession = {
  conversation: number
  privateOnly: true
  turns: number
  people: {
    name: string
    photo?: string
    kind: 'customer' | 'staff' | 'agent'
  }[]
}

function useSupportSession(ticket: string) {
  const me = useMe()
  const enabled =
    location.origin === 'http://127.0.0.1:32886' && me.data?.staff === true
  const result = useQuery({
    queryKey: ['lab-session', ticket],
    enabled,
    retry: false,
    gcTime: 0,
    refetchInterval: 30000,
    queryFn: async ({ signal }): Promise<SupportSession | null> => {
      const response = await fetch(
        '/api/staff/tickets/' + encodeURIComponent(ticket) + '/support-details',
        { signal, cache: 'no-store' }
      )
      if (!response.ok) return null
      return response.json()
    },
  })
  return enabled && !result.isError ? result.data : null
}

function People({
  thread,
  earlier,
}: {
  thread: TicketThread
  earlier: boolean
}) {
  const session = useSupportSession(thread.ticket.id)
  const names = new Map<
    string,
    { name: string; photo?: string; kind: 'customer' | 'staff' | 'agent' }
  >()
  function add(name: string, kind: 'customer' | 'staff' | 'agent') {
    if (name.trim()) names.set(kind + '/' + name, { name, kind })
  }
  add(thread.ticket.openedName, 'customer')
  for (const m of thread.messages) add(m.author, m.kind)
  if (session) {
    names.clear()
    session.people.forEach((person, index) => names.set(String(index), person))
  }
  return (
    <section>
      {session && (
        <div className='mb-4 space-y-1 border-b pb-3'>
          <h3 className='font-medium'>Chatwoot #{session.conversation}</h3>
          <p className='text-xs text-muted-foreground'>
            OpenClaw · Private drafts only
          </p>
          <p className='text-xs text-muted-foreground'>
            Customer turns · {session.turns}
          </p>
        </div>
      )}
      <h3 className='mb-2 text-sm text-muted-foreground'>People</h3>
      <ul className='space-y-0.5'>
        {Array.from(names, ([id, { name, kind, photo }]) => (
          <li key={id} className='flex min-h-7 items-center gap-2 text-sm'>
            <span
              aria-hidden
              className={cn(
                'grid size-6 shrink-0 place-items-center overflow-hidden rounded-full text-[9px] font-semibold text-white',
                kind === 'staff'
                  ? 'bg-teal-700'
                  : kind === 'agent'
                    ? 'bg-indigo-600'
                    : 'bg-sky-700'
              )}
            >
              {photo &&
              kind === 'customer' &&
              photo.startsWith('data:image/png;base64,') ? (
                <img src={photo} alt='' className='size-full object-cover' />
              ) : (
                initials(name)
              )}
            </span>
            <span className='min-w-0 wrap-anywhere'>
              {name}
              {session && kind !== 'agent' && (
                <span className='ms-1.5 text-xs text-muted-foreground'>
                  {kind === 'staff' ? 'Arc Forge' : 'Customer'}
                </span>
              )}
              {kind === 'staff' && (
                <span
                  title='Arc Forge team member'
                  className='ms-1.5 inline-flex align-middle'
                >
                  <ArcForgeMark
                    aria-label='Arc Forge team member'
                    className='size-3.5'
                  />
                </span>
              )}
              {kind === 'agent' && (
                <span
                  title='AI agent'
                  role='img'
                  aria-label='AI agent'
                  className='ms-1.5 inline-flex items-center gap-1 rounded-md bg-indigo-500/10 px-1.5 py-0.5 align-middle text-[10px] font-semibold text-indigo-700 dark:text-indigo-300'
                >
                  <Bot aria-hidden className='size-3.5' />
                  AI
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {earlier && !session && (
        <p className='mt-2 text-xs text-muted-foreground'>
          Load earlier messages to see more participants.
        </p>
      )}
    </section>
  )
}

type Props = {
  thread: TicketThread
  earlier: boolean
  open: boolean
  toggle: (value: boolean) => void
}
export function DetailsToggle({ thread, earlier, open, toggle }: Props) {
  return (
    <>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            aria-label='People'
            title='People'
            variant='ghost'
            size='sm'
            className='hidden gap-1 px-2 text-muted-foreground sm:flex'
          >
            <Users />
            <ChevronDown className='size-3' />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align='end'
          className='max-h-[65dvh] overflow-auto rounded-2xl'
        >
          <People thread={thread} earlier={earlier} />
        </PopoverContent>
      </Popover>
      <Button
        variant='ghost'
        size='icon'
        title='Details'
        aria-label='Details'
        aria-expanded={open}
        aria-controls={open ? 'request-details' : undefined}
        onClick={() => toggle(!open)}
        className='shrink-0 rounded-xl text-muted-foreground aria-expanded:bg-accent aria-expanded:text-foreground'
      >
        <ListChecks />
      </Button>
    </>
  )
}

export function RequestDetails({
  thread,
  earlier,
  open,
  toggle,
  busy,
  refresh,
}: Props & { busy: boolean; refresh: () => void }) {
  const reserve = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!open) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      toggle(false)
      document
        .querySelector<HTMLButtonElement>('[aria-controls="request-details"]')
        ?.focus()
    }
    function outside(event: PointerEvent) {
      const card = panel.current
      if (!card || !(event.target instanceof Node)) return
      if (
        card.parentElement?.contains(event.target) &&
        !card.contains(event.target) &&
        reserve.current?.clientWidth === 0
      )
        toggle(false)
    }
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('keydown', escape)
      document.removeEventListener('pointerdown', outside)
    }
  }, [open, toggle])
  const ticket = thread.ticket
  const closed = ticket.state === 'closed'
  const content = (
    <div className='divide-y text-sm'>
      <div className='pb-4'>
        <People thread={thread} earlier={earlier} />
      </div>
      <section className='pt-3'>
        <div className='mb-2 flex items-center justify-between text-muted-foreground'>
          <h3>Task progress</h3>
          <Button
            variant='ghost'
            size='icon'
            className='-me-2 size-7'
            aria-label='Refresh progress'
            title='Refresh progress'
            disabled={busy}
            onClick={refresh}
          >
            <RefreshCw
              className={cn('size-3.5', busy && 'motion-safe:animate-spin')}
            />
          </Button>
        </div>
        <p role='status' className='flex items-center gap-2'>
          {closed ? (
            <CircleCheck className='size-4 text-green-500' />
          ) : (
            <CircleDashed className='size-4 text-muted-foreground' />
          )}
          {closed
            ? 'Closed'
            : ticket.state === 'waiting'
              ? 'Waiting for your reply'
              : 'Waiting for Arc Forge'}
        </p>
        <p className='mt-2 text-xs text-muted-foreground'>
          {requestChannelLabel(ticket)} &middot; Updated {since(ticket.updated)}
        </p>
      </section>
    </div>
  )
  // OpenClaw desktop details reserve the card and outer gutter only in wide frames.
  return (
    <>
      <div
        ref={reserve}
        aria-hidden
        className={cn(
          'w-0 shrink-0 motion-safe:transition-[width] motion-safe:duration-[280ms] motion-safe:ease-[cubic-bezier(.32,.72,0,1)]',
          open && '@min-[1141px]/chat:w-[313px]'
        )}
      />
      <aside
        ref={panel}
        aria-hidden={!open}
        inert={!open}
        id='request-details'
        aria-label='Details'
        className={cn(
          'absolute end-[13px] top-2 z-20 max-h-[calc(100%-16px)] w-[300px] max-w-[calc(100%-21px)] overflow-y-auto overscroll-contain rounded-[20px] border bg-popover p-4 text-popover-foreground shadow-md motion-safe:transition-[translate,opacity] motion-safe:duration-[280ms] motion-safe:ease-[cubic-bezier(.32,.72,0,1)]',
          !open &&
            'pointer-events-none translate-x-[calc(100%+16px)] opacity-0 rtl:-translate-x-[calc(100%+16px)]'
        )}
      >
        {content}
      </aside>
    </>
  )
}
