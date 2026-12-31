import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ChevronRight, Inbox, TriangleAlert, X } from 'lucide-react'
import { fetchApi } from '@/lib/staff-signin'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'

type Incident = {
  occurrence: string
  title: string
  at: number
  read: boolean
  gatewayId: string
  generation: number
  computerId: string
  agentId: string | null
}
type Props = {
  accountId: string
  recipient: string
  grantRevision: string
  expiresAt: number
  // Resolve names and navigation again against the visible inventory.
  label: (item: Incident) => string | null
  openDetails: (item: Incident) => void
}

export function SignalsInbox(props: Props) {
  return (
    <InboxPanel
      key={JSON.stringify([
        props.accountId,
        props.recipient,
        props.grantRevision,
        props.expiresAt,
      ])}
      {...props}
    />
  )
}

function InboxPanel({
  accountId,
  recipient,
  grantRevision,
  expiresAt,
  label,
  openDetails,
}: Props) {
  const [open, setOpen] = useState(false)
  const { isMobile, setOpenMobile } = useSidebar()
  const [tab, setTab] = useState('All')
  const path =
    '/api/accounts/' + encodeURIComponent(accountId) + '/notifications'
  const feed = useQuery({
    queryKey: ['signals-inbox', path, recipient, grantRevision, expiresAt],
    gcTime: 0,
    retry: false,
    refetchInterval: 30000,
    refetchOnReconnect: 'always',
    refetchOnWindowFocus: 'always',
    queryFn: async ({ signal }) => {
      if (Date.now() >= expiresAt) throw Error()
      const res = await fetchApi(path, { signal, cache: 'no-store' })
      if (!res.ok) throw Error()
      return ((await res.json()) as { items: Incident[] }).items
    },
  })
  const mark = useMutation({
    retry: false,
    mutationFn: async ({
      items,
      action,
    }: {
      items: Incident[]
      action: 'read' | 'dismiss'
    }) => {
      for (const item of items) {
        if (Date.now() >= expiresAt) throw Error()
        const response = await fetchApi(
          path + '/' + encodeURIComponent(item.occurrence) + '/receipt',
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          }
        )
        if (!response.ok) throw Error()
      }
    },
    onSettled: async () => {
      await feed.refetch()
    },
  })
  const [expired, setExpired] = useState(() => Date.now() >= expiresAt)
  useEffect(() => {
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, expiresAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [expiresAt])
  const failed = feed.isError || expired
  const shown = failed
    ? []
    : (feed.data ?? []).flatMap((item) => {
        const name = label(item)
        return name ? [{ item, name }] : []
      })
  const count = shown.length
  return (
    <SidebarMenuItem>
      <Popover
        open={open}
        onOpenChange={(value) => {
          setOpen(value)
          if (value) {
            setTab('All')
            void feed.refetch()
          }
        }}
      >
        <PopoverTrigger asChild>
          <SidebarMenuButton
            tooltip='Inbox'
            aria-label={
              'Inbox, ' +
              count +
              (count === 1 ? ' notification' : ' notifications')
            }
          >
            <Inbox />
            <span>Inbox</span>
            {count > 0 && (
              <strong style={{ marginInlineStart: 'auto' }}>{count}</strong>
            )}
          </SidebarMenuButton>
        </PopoverTrigger>
        <PopoverContent
          side={isMobile ? 'top' : 'right'}
          align={isMobile ? 'start' : 'end'}
          sideOffset={10}
          collisionPadding={8}
          aria-label='Inbox'
          className='p-0'
          style={{ width: 'min(23rem, calc(100vw - 1rem))' }}
        >
          <header className='flex items-center justify-between p-4'>
            <strong>Inbox</strong>
            <button aria-label='Close inbox' onClick={() => setOpen(false)}>
              <X className='size-4' />
            </button>
          </header>
          <nav
            aria-label='Inbox categories'
            className='flex gap-4 border-b px-4'
          >
            {['All', 'System'].map((t) => (
              <button
                key={t}
                className={
                  tab === t ? 'pb-2 font-medium' : 'pb-2 text-muted-foreground'
                }
                style={{ borderBottomWidth: tab === t ? 2 : 0 }}
                aria-pressed={tab === t}
                onClick={() => setTab(t)}
              >
                {t}
              </button>
            ))}
          </nav>
          <div
            className='overflow-y-auto'
            style={{ maxHeight: 'min(24rem, 55vh)' }}
          >
            {failed ? (
              <p role='alert' className='p-4'>
                Couldn’t load notifications.{' '}
                <button
                  className='underline'
                  onClick={() => void feed.refetch()}
                >
                  Retry
                </button>
              </p>
            ) : feed.isPending ? (
              <p role='status' className='p-4'>
                Checking for alerts…
              </p>
            ) : !count ? (
              <div className='flex flex-col items-center gap-2 p-6 text-muted-foreground'>
                <Inbox />
                {tab === 'System'
                  ? 'No system alerts.'
                  : 'No requests or alerts yet.'}
              </div>
            ) : (
              shown.map(({ item, name }) => (
                <div
                  key={item.occurrence}
                  className='flex items-center gap-2 border-b p-3'
                >
                  <button
                    className='flex min-w-0 flex-1 items-center gap-3'
                    style={{ textAlign: 'start' }}
                    onClick={() => {
                      if (Date.now() >= expiresAt) return
                      mark.mutate({ items: [item], action: 'read' })
                      setOpen(false)
                      setOpenMobile(false)
                      openDetails(item)
                    }}
                  >
                    <TriangleAlert
                      className='size-4 shrink-0'
                      style={{ color: 'oklch(76.9% 0.188 70.08)' }}
                    />
                    <span className='min-w-0 flex-1'>
                      <span
                        className={item.read ? 'block' : 'block font-semibold'}
                      >
                        {item.title}
                      </span>
                      <span className='block truncate text-xs text-muted-foreground'>
                        {name}
                      </span>
                      <time
                        className='text-xs text-muted-foreground'
                        dateTime={new Date(item.at).toISOString()}
                      >
                        {new Date(item.at).toLocaleString()}
                      </time>
                    </span>
                    <ChevronRight className='size-4 shrink-0' />
                  </button>
                  <button
                    aria-label={'Dismiss ' + name + ' ' + item.title}
                    disabled={mark.isPending}
                    onClick={() =>
                      mark.mutate({ items: [item], action: 'dismiss' })
                    }
                  >
                    <X className='size-4' />
                  </button>
                </div>
              ))
            )}
          </div>
          {mark.isError && (
            <p role='alert' className='p-3'>
              Couldn’t save your Inbox changes. Try again.
            </p>
          )}
          {count > 0 && (
            <footer className='p-3' style={{ textAlign: 'end' }}>
              <button
                disabled={mark.isPending}
                onClick={() =>
                  mark.mutate({
                    items: shown.map((row) => row.item),
                    action: 'dismiss',
                  })
                }
              >
                Dismiss shown
              </button>
            </footer>
          )}
        </PopoverContent>
      </Popover>
    </SidebarMenuItem>
  )
}
