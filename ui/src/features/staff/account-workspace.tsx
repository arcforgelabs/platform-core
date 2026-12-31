import { useRef, useState, type ReactNode } from 'react'
import {
  ChevronRight,
  ClipboardList,
  Copy,
  History,
  Info,
  Monitor,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import { diagnosticsTarget } from '@/lib/diagnostics-target'
import { type StaffAccount } from '@/lib/staff-api'
import { cn } from '@/lib/utils'
import { useIsMobile } from '@/hooks/use-mobile'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ReefRpc } from '@/components/reef-rpc'

const sections = [
  { id: 'overview', label: 'Overview', icon: Info },
  { id: 'people', label: 'People', icon: Users },
  { id: 'boxes', label: 'Computers', icon: Monitor },
  { id: 'orders', label: 'Orders', icon: ClipboardList },
  { id: 'activity', label: 'Activity', icon: History },
] as const

type AccountSection = (typeof sections)[number]['id']

type AccountWorkspaceProps = {
  account: StaffAccount
  actions: ReactNode
  notice: ReactNode
  people: ReactNode
  orders: ReactNode
  activity: ReactNode
}

export function AccountWorkspace({
  account,
  actions,
  notice,
  people,
  orders,
  activity,
}: AccountWorkspaceProps) {
  const [section, setSection] = useState('overview')
  const [boxId, setBoxId] = useState<string>()
  const tabButtons = useRef<
    Partial<Record<AccountSection, HTMLButtonElement | null>>
  >({})
  const isMobile = useIsMobile()
  const box = account.boxes.find((b) => b.id === boxId) ?? account.boxes[0]
  const { id, name } = account.account

  function showSection(next: AccountSection) {
    setSection(next)
    tabButtons.current[next]?.focus()
  }

  return (
    <article aria-label={`Account ${id}`} className='space-y-4'>
      <div className='flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-card p-4'>
        <h2 className='min-w-0 text-xl font-semibold break-words text-strong'>
          {name}
        </h2>
        <code className='text-sm text-muted-foreground'>{id}</code>
        <Button
          variant='ghost'
          size='sm'
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(id)
              toast.success('Account ID copied')
            } catch {
              toast.error('Could not copy the account ID')
            }
          }}
        >
          <Copy />
          Copy account ID
        </Button>
        <div className='ms-auto empty:hidden'>{actions}</div>
      </div>
      {notice}

      <Tabs
        value={section}
        onValueChange={setSection}
        orientation={isMobile ? 'horizontal' : 'vertical'}
        className='flex-col gap-0 rounded-xl border bg-card md:flex-row'
      >
        <TabsList
          aria-label='Account sections'
          className='flex h-auto w-full flex-wrap justify-start gap-1 rounded-none border-b bg-transparent p-2 md:w-36 md:shrink-0 md:flex-col md:flex-nowrap md:items-stretch md:border-e md:border-b-0 xl:w-44'
        >
          {sections.map(({ id, label, icon: Icon }) => (
            <TabsTrigger
              key={id}
              value={id}
              ref={(button) => {
                tabButtons.current[id] = button
              }}
              className='h-9 flex-none justify-start px-3 md:h-10'
            >
              <Icon aria-hidden='true' />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value='overview' className='min-w-0 space-y-4 p-4'>
          <section
            aria-label='Computers'
            className='rounded-lg border bg-background'
          >
            <h3 className='px-3 py-2.5 font-semibold'>Computers</h3>
            {account.boxes.length ? (
              <ul className='divide-y border-t'>
                {account.boxes.map((entry) => (
                  <li key={entry.id}>
                    <Button
                      type='button'
                      variant='ghost'
                      className='h-auto min-h-11 w-full justify-between px-3 py-2 text-start whitespace-normal focus-visible:ring-inset'
                      onClick={() => {
                        setBoxId(entry.id)
                        showSection('boxes')
                      }}
                    >
                      <span className='flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1'>
                        <span className='min-w-0 grow break-words'>
                          {entry.label}
                        </span>
                        <BoxStatus status={entry.status} />
                      </span>
                      <ChevronRight
                        aria-hidden='true'
                        className='text-muted-foreground'
                      />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className='border-t px-3 py-2.5 text-sm text-muted-foreground'>
                No computers to show.
              </p>
            )}
          </section>
          <section
            aria-label='People'
            className='rounded-lg border bg-background'
          >
            <h3 className='px-3 py-2.5 font-semibold'>People</h3>
            {account.members.length ? (
              <ul className='divide-y border-t'>
                {account.members.map((member) => (
                  <li
                    key={member.uid}
                    className='flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm'
                  >
                    <div className='min-w-0 grow break-words'>
                      <p className='font-medium'>
                        {member.name || member.email}
                      </p>
                      {member.name && member.name !== member.email && (
                        <p className='text-xs text-muted-foreground'>
                          {member.email}
                        </p>
                      )}
                    </div>
                    <Badge variant='outline' className='capitalize'>
                      {member.role}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className='border-t px-3 py-2.5 text-sm text-muted-foreground'>
                No people to show.
              </p>
            )}
          </section>
        </TabsContent>
        <TabsContent value='people' className='min-w-0 p-4'>
          {people}
        </TabsContent>
        <TabsContent value='boxes' className='min-w-0 p-4'>
          <div className='grid gap-4 @5xl/content:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]'>
            <div className='min-w-0 space-y-3'>
              <h3 className='font-semibold'>Computers</h3>
              {account.boxes.length === 0 && (
                <p className='text-sm text-muted-foreground'>No computers.</p>
              )}
              <ul className='space-y-2'>
                {account.boxes.map((entry) => (
                  <li key={entry.id}>
                    <Button
                      variant='outline'
                      aria-pressed={entry.id === box?.id}
                      className='h-auto min-h-11 w-full justify-start px-3 py-2 whitespace-normal aria-pressed:border-primary/70 aria-pressed:bg-primary/10'
                      onClick={() => setBoxId(entry.id)}
                    >
                      <span className='me-auto min-w-0 text-start break-words'>
                        {entry.label}
                      </span>
                      <BoxStatus status={entry.status} />
                      <ChevronRight aria-hidden='true' />
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
            {box && (
              <section
                aria-label='Selected computer'
                className='min-w-0 space-y-4 rounded-lg border bg-background p-4'
              >
                <div className='space-y-1'>
                  <h4 className='text-lg font-semibold break-words text-strong'>
                    {box.label}
                  </h4>
                  <BoxStatus status={box.status} />
                  {id === diagnosticsTarget && box.id === diagnosticsTarget && (
                    <ReefRpc staff />
                  )}
                </div>
                <dl className='grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 border-t pt-4 text-sm'>
                  <dt className='text-muted-foreground'>Computer ID</dt>
                  <dd className='font-mono break-all'>{box.id}</dd>
                  <dt className='text-muted-foreground'>Hostname</dt>
                  <dd className='break-all'>{box.hostname}</dd>
                  {box.version && (
                    <>
                      <dt className='text-muted-foreground'>Version</dt>
                      <dd className='break-words'>{box.version}</dd>
                    </>
                  )}
                </dl>
                <div className='flex flex-wrap gap-2'>
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={() => showSection('people')}
                  >
                    View account people
                  </Button>
                  <Button
                    size='sm'
                    variant='ghost'
                    onClick={() => showSection('activity')}
                  >
                    View account activity
                  </Button>
                </div>
              </section>
            )}
          </div>
        </TabsContent>
        <TabsContent value='orders' className='min-w-0 p-4'>
          {orders}
        </TabsContent>
        <TabsContent value='activity' className='min-w-0 p-4 break-words'>
          {activity}
        </TabsContent>
      </Tabs>
    </article>
  )
}

function BoxStatus({ status }: { status: string | null }) {
  const ready = status === 'ready' || status === 'online'
  return (
    <span className='inline-flex items-center gap-1.5 text-start text-xs text-muted-foreground'>
      <span
        aria-hidden='true'
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          ready ? 'bg-green-500' : 'bg-muted-foreground'
        )}
      />
      {status
        ? status.charAt(0).toUpperCase() + status.slice(1)
        : 'Status unavailable'}
    </span>
  )
}
