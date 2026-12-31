import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  Cloud,
  Activity,
  Pause,
  CircleDashed,
  LoaderCircle,
  WifiOff,
  Unplug,
  ChevronDown,
  ListFilter,
  RotateCcw,
  Ellipsis,
  Laptop,
  PanelRight,
  Plus,
  ArrowDownAZ,
  ArrowDownZA,
  Search,
  Upload,
} from 'lucide-react'
import { type Claw, homeAgent, useClaws, useMe } from '@/lib/api'
import { useAgentStatuses } from '@/lib/console-api'
import {
  type SelfHostedGateway,
  useSelfHostedGateways,
} from '@/lib/local-gateways-api'
import { matches } from '@/lib/search'
import { cn } from '@/lib/utils'
import {
  useIsMobile,
  useDrawerLayout,
  usePhoneHeader,
} from '@/hooks/use-mobile'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { CollectionToolbar, NoMatch } from '@/components/collection-toolbar'
import { EmptyState } from '@/components/empty-state'
import { useOrganisation } from '@/components/layout/use-organisation'
import { Page, QueryView } from '@/components/page'
import { AgentBackups, AgentImport } from '@/features/backups'
import { ConnectComputerDialog } from '@/features/onboarding/connect-computer'
import {
  useSystemAgents,
  type Agent as SystemAgent,
} from '../gateways/system-access'
import { AgentDetails } from './agent-details'
import { ClawCard } from './claw-card'
import { EmptyAgents } from './empty-agents'
import { GalleryStudio } from './gallery-studio'
import { GalleryTracking } from './gallery-tracking'
import './gallery.css'
import { useLocalPrimary } from './local-primary'
import { SelfHostedCard } from './self-hosted-card'
import { TwoStepNudge } from './two-step-nudge'

type Filter = 'updating' | 'all' | 'online' | 'offline' | 'unknown'
type LocalStatus =
  'updating' | NonNullable<SelfHostedGateway['remote']>['status']
export type Agent =
  | { kind: 'native'; id: string; claw: Claw }
  | {
      kind: 'self-hosted'
      id: string
      gateway: SelfHostedGateway
      status: LocalStatus
    }
// The code keeps the word claw; people see Agents, the OpenClaw word.
export function Claws() {
  const drawer = useDrawerLayout(),
    phone = usePhoneHeader(),
    tablet = drawer && !phone
  const {
    backup,
    tool,
    local: linked,
    cloud: linkedCloud,
    account: linkedAccount,
  } = useSearch({ from: '/_authenticated/agents', shouldThrow: false }) ?? {}
  const query = useClaws()
  const { active, canCreate } = useOrganisation()

  const selfHosted = useSelfHostedGateways(
    backup || tool === 'import' || !active ? [] : [active]
  )

  const [search, setSearch] = useState('')
  const [nameOrder, setNameOrder] = useState<NameOrder>('off')
  const [sort, setSort] = useState<Sort>('default')
  const viewer = useMe().data
  const hosts = useSystemAgents(
    sort === 'machine' ? active?.id : undefined,
    viewer?.uid,
    viewer?.inventoryAccount === active?.id && !!active
  )
  const [filter, setFilter] = useState<Filter>('all')

  const [connectOpen, setConnectOpen] = useState(false)

  const [scope, setScope] = useState<{
    account?: string
    kind: 'All' | 'Cloud' | 'Local'
  }>({ kind: 'All' })
  const primary = useLocalPrimary(active?.id)
  const cloud = useAgentStatuses(query.data) ?? []
  const local = selfHosted.gateways
  const mixed = cloud.length > 0 && local.length > 0
  const kind = mixed && scope.account === active?.id ? scope.kind : 'All'
  const list = useAgentList(
    kind === 'Local' ? [] : cloud,
    kind === 'Cloud' ? [] : local,
    filter,
    nameOrder,
    search,
    local.some((g) => g.id === primary.id)
  )

  const navigate = useNavigate()
  const selected =
    linked && linkedAccount
      ? 'self-hosted:' + linkedAccount + ':' + linked
      : linkedCloud
        ? 'native:' + (linkedAccount ?? '') + ':' + linkedCloud
        : undefined
  function setSelected(id?: string) {
    const entry = list.shown.find((a) => a.id === id)
    void navigate({
      to: '/agents',
      replace: true,
      resetScroll: false,
      search: {
        account:
          entry?.kind === 'native'
            ? entry.claw.account
            : (entry?.gateway.account ?? linkedAccount),
        local: entry?.kind === 'self-hosted' ? entry.gateway.id : undefined,
        cloud: entry?.kind === 'native' ? entry.claw.name : undefined,
      },
    })
  }
  const compact = useIsMobile('(max-width: 767px)')
  const current = list.shown.find((a) => a.id === selected)
  const close = () => setSelected(undefined)
  if (backup || tool === 'import')
    return (
      <Page title={backup ? 'Backups' : 'Agents'}>
        {backup ? <AgentBackups agent={backup} /> : <AgentImport />}
      </Page>
    )

  return (
    <Page
      title='Agents'
      wide={!!current && !compact}
      contentClassName='agents-page'
      toolbar={
        <CollectionToolbar
          status={
            <>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    size='icon'
                    variant='ghost'
                    aria-label='Search agents'
                    className={cn(
                      'relative shrink-0 text-muted-foreground data-[state=open]:bg-accent',
                      search.trim() && 'bg-accent text-strong'
                    )}
                  >
                    <Search />
                    {search.trim() && (
                      <span
                        aria-hidden
                        className='absolute end-1 top-1 size-1.5 rounded-full bg-primary'
                      />
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align='end'
                  collisionPadding={12}
                  className='max-w-[calc(100vw-1.5rem)] rounded-xl p-1'
                >
                  <label className='relative block'>
                    <Search
                      aria-hidden
                      className='pointer-events-none absolute inset-s-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground'
                    />
                    <Input
                      type='search'
                      aria-label='Search agents'
                      placeholder='Search agents...'
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className='h-9 rounded-lg border-transparent bg-card ps-9 shadow-none dark:bg-card'
                    />
                  </label>
                </PopoverContent>
              </Popover>
              <FilterSort
                nameOrder={nameOrder}
                onNameOrder={setNameOrder}
                sort={sort}
                onSort={setSort}
                counts={list.counts}
                placement={
                  mixed
                    ? {
                        kind,
                        cloud: cloud.length,
                        local: local.length,
                        change: (kind) => {
                          close()
                          setScope({ account: active?.id, kind })
                        },
                      }
                    : undefined
                }
                filter={filter}
                onFilter={setFilter}
              />
              <Button
                variant='ghost'
                size='icon'
                aria-label='Agent details'
                title={current ? 'Close agent details' : 'Show agent details'}
                aria-expanded={!!current}
                disabled={!list.shown.length}
                className='text-muted-foreground aria-expanded:bg-accent aria-expanded:text-strong'
                onClick={() =>
                  setSelected(current ? undefined : list.shown[0]?.id)
                }
              >
                <PanelRight />
              </Button>
            </>
          }
          action={
            <div className='flex'>
              {canCreate && !tablet && (
                <Button asChild className='rounded-e-none'>
                  <Link to='/create-agent' search={{ account: active?.id }}>
                    <Plus /> Create agent
                  </Link>
                </Button>
              )}
              <DropdownMenu modal={false}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size='icon'
                        aria-label='More ways to add an agent'
                        variant={tablet || !canCreate ? 'ghost' : 'default'}
                        className={
                          tablet || !canCreate
                            ? 'text-muted-foreground'
                            : 'rounded-s-none border-s border-primary-foreground/20'
                        }
                      >
                        {tablet || !canCreate ? <Ellipsis /> : <ChevronDown />}
                      </Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side='bottom'>
                    More ways to add
                  </TooltipContent>
                </Tooltip>
                <DropdownMenuContent align='end' className='w-52'>
                  {tablet && canCreate && (
                    <DropdownMenuItem asChild>
                      <Link to='/create-agent' search={{ account: active?.id }}>
                        <Plus /> Create agent
                      </Link>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem asChild>
                    <Link to='/agents' search={{ tool: 'import' }}>
                      <Upload /> Import agent
                    </Link>
                  </DropdownMenuItem>
                  {active && (
                    <DropdownMenuItem onSelect={() => setConnectOpen(true)}>
                      <Laptop /> Connect a computer
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          }
        />
      }
    >
      <TwoStepNudge />
      {active && (
        <ConnectComputerDialog
          key={active.id}
          accounts={[active]}
          open={connectOpen}
          onOpenChange={setConnectOpen}
        />
      )}
      {selfHosted.error && (
        <p role='alert' className='mb-4 text-sm text-destructive'>
          Could not load all Local agents.
        </p>
      )}
      {query.isPending && <GalleryLoading />}
      {!query.isPending && (
        <QueryView query={query} what='The agent list'>
          {() => (
            <GalleryStudio>
              <div
                className='agent-layout'
                data-expanded={!!current && !compact}
              >
                <div className='min-w-0'>
                  <GalleryTracking>
                    <Agents
                      list={list}
                      pending={selfHosted.pending}
                      filter={filter}
                      hosts={hosts}
                      sort={sort}
                      selected={current?.id}
                      select={setSelected}
                    />
                  </GalleryTracking>
                </div>
                {current && (
                  <AgentDetails
                    agent={current}
                    compact={compact}
                    close={close}
                  />
                )}
              </div>
            </GalleryStudio>
          )}
        </QueryView>
      )}
    </Page>
  )
}

function useAgentList(
  claws: Claw[],
  selfHosted: SelfHostedGateway[],
  filter: Filter,
  sort: NameOrder,
  search: string,
  hasLocalPrimary: boolean
) {
  const [now, setNow] = useState(Date.now)
  const nextExpiry = selfHosted.reduce(
    (earliest, { remote }) =>
      remote?.status === 'ready' &&
      remote.readyUntil != null &&
      remote.readyUntil > now
        ? Math.min(earliest, remote.readyUntil)
        : earliest,
    Infinity
  )
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return
    const updateClock = () => setNow(Date.now())
    const timer = window.setTimeout(
      updateClock,
      Math.max(0, nextExpiry - Date.now())
    )
    document.addEventListener('visibilitychange', updateClock)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', updateClock)
    }
  }, [nextExpiry])

  const primary = homeAgent(claws)
  const agents: Agent[] = [
    ...claws.map((claw): Agent => ({
      kind: 'native',
      id: `native:${claw.account ?? ''}:${claw.name}`,
      claw: hasLocalPrimary
        ? { ...claw, primary: false }
        : claw === primary
          ? { ...claw, primary: true }
          : claw,
    })),
    ...selfHosted.map((gateway): Agent => {
      const { remote } = gateway
      const status =
        remote?.status === 'ready' && now >= (remote.readyUntil ?? 0)
          ? 'unavailable'
          : (remote?.status ?? 'disabled')
      return {
        kind: 'self-hosted',
        id: `self-hosted:${gateway.account}:${gateway.id}`,
        gateway,
        status,
      }
    }),
  ]
  // An agent with no status has not reported one: not offline, but
  // Unknown (25 Nov 2026: All 2 with Online 0 and Offline 0).
  const stateOf = (agent: Agent): Filter => {
    if (agent.kind === 'self-hosted') {
      if (agent.status === 'updating') return 'updating'
      if (agent.status === 'ready') return 'online'
      if (agent.status === 'unavailable') return 'offline'
      return 'unknown'
    }
    if (agent.claw.status === 'updating') return 'updating'
    if (agent.claw.connection === 'stale') return 'offline'
    const status = agent.claw.status
    return !status ? 'unknown' : status === 'online' ? 'online' : 'offline'
  }
  const results = agents.filter((a) =>
    a.kind === 'native'
      ? matches(search, a.claw.label, a.claw.name)
      : matches(search, a.gateway.name, a.gateway.id)
  )
  const shown = results.filter((c) => filter === 'all' || stateOf(c) === filter)
  if (sort === 'asc' || sort === 'desc') {
    const name = (a: Agent) =>
      a.kind === 'native' ? a.claw.label : a.gateway.name
    const collator = new Intl.Collator(undefined, {
      numeric: true,
      sensitivity: 'base',
    })
    shown.sort(
      (a, b) => (sort === 'asc' ? 1 : -1) * collator.compare(name(a), name(b))
    )
  }
  const counts: Record<Filter, number> = {
    all: results.length,
    online: 0,
    updating: 0,
    offline: 0,
    unknown: 0,
  }
  for (const agent of results) counts[stateOf(agent)]++
  return { empty: agents.length === 0, search, counts, shown }
}

function GalleryLoading() {
  return (
    <div className='portraits' role='status' aria-label='Loading agents'>
      {Array.from({ length: 3 }, (_, i) => (
        <div
          key={i}
          aria-hidden
          className='flex h-[240px] flex-col items-center gap-7 rounded-[18px] border bg-card pt-14'
        >
          <Skeleton className='size-16 rounded-full' />
          <Skeleton className='h-5 w-20 rounded-md' />
        </div>
      ))}
    </div>
  )
}

function Agents({
  hosts,
  list,
  sort,
  pending,
  filter,
  selected,
  select,
}: {
  hosts?: SystemAgent[]
  sort: Sort
  list: ReturnType<typeof useAgentList>
  pending: boolean
  filter: Filter
  selected?: string
  select: (id: string) => void
}) {
  const { empty, shown } = list

  if (empty) return pending ? <GalleryLoading /> : <EmptyAgents />

  function signal(a: Agent) {
    if (a.kind === 'native') {
      if (a.claw.status === 'updating') return 'updating'
      if (a.claw.connection === 'stale') return 'offline'
      return !a.claw.status
        ? 'unknown'
        : a.claw.status === 'online'
          ? 'online'
          : 'offline'
    }
    return a.status === 'ready'
      ? 'online'
      : a.status === 'unavailable'
        ? 'offline'
        : a.status
  }
  const renderAgent = (agent: Agent) => (
    <div
      data-signal={signal(agent)}
      onAnimationEnd={(event) => {
        if (
          event.animationName !== 'gallery-ripple' &&
          event.animationName !== 'gallery-echo'
        )
          return
        // Restart both waves together only after the full pair and rest.
        const card = event.currentTarget
        const variation =
          parseFloat(
            getComputedStyle(card).getPropertyValue('--gallery-variation') ||
              '50%'
          ) / 100
        card.style.setProperty(
          '--gallery-jitter',
          String(1 + (Math.random() * 2 - 1) * variation * 0.16)
        )
        card.style.setProperty(
          '--gallery-pulse',
          event.animationName === 'gallery-ripple' ? 'pulse-b' : 'pulse-a'
        )
        card.style.setProperty(
          '--gallery-cycle',
          event.animationName === 'gallery-ripple'
            ? 'gallery-echo'
            : 'gallery-ripple'
        )
      }}
      className={cn(
        'relative h-full cursor-pointer rounded-[18px] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring [&>[data-slot=card]]:h-full',
        selected === agent.id && 'agent-selected'
      )}
      onClick={(e) => {
        if (
          e.target instanceof Element &&
          e.currentTarget.contains(e.target) &&
          !e.target.closest('button,a,input,select,textarea,[role=menuitem]')
        )
          select(agent.id)
      }}
    >
      <button
        type='button'
        aria-pressed={selected === agent.id}
        className='sr-only'
        onClick={() => select(agent.id)}
        aria-label={
          'Details for ' +
          (agent.kind === 'native' ? agent.claw.label : agent.gateway.name)
        }
      />
      {agent.kind === 'native' ? (
        <ClawCard
          selected={selected === agent.id}
          profileShortcut={() => select(agent.id)}
          offline={signal(agent) === 'offline'}
          details
          claw={agent.claw}
          layout='row'
        />
      ) : (
        <SelfHostedCard
          selected={selected === agent.id}
          onDetails={() => select(agent.id)}
          gateway={agent.gateway}
          status={agent.status}
          row
        />
      )}
    </div>
  )
  if (!shown.length && list.search.trim())
    return <NoMatch search={list.search} />
  if (!shown.length)
    return (
      <EmptyState
        shape='cards'
        title={
          filter === 'unknown'
            ? 'Every agent has reported its status'
            : `No agents are ${filter} now`
        }
      />
    )

  const lanes = [
    ['online', 'Online', Activity],
    ['updating', 'Updating', LoaderCircle],
    ['offline', 'Offline', WifiOff],
    ['paused', 'Disconnected', Pause],
    ['disabled', 'Access off', Unplug],
    ['unknown', 'Status unknown', CircleDashed],
  ] as const
  const gallery = (items: Agent[]) => (
    <div className='portraits'>
      {items.map((a) => (
        <div key={a.id}>{renderAgent(a)}</div>
      ))}
    </div>
  )
  if (sort === 'default') return gallery(shown)
  const groups = new Map<
    string,
    { title: string; Icon: typeof Cloud; items: Agent[] }
  >()
  if (sort === 'host') {
    const cloud = shown.filter((a) => a.kind === 'native')
    const local = shown.filter((a) => a.kind === 'self-hosted')
    if (cloud.length)
      groups.set('cloud', { title: 'Cloud', Icon: Cloud, items: cloud })
    if (local.length)
      groups.set('local', { title: 'Local', Icon: Laptop, items: local })
  } else if (sort === 'machine') {
    const byAgent = new Map(hosts?.map((a) => [a.agentId, a.computerId]))
    for (const a of shown) {
      const native = a.kind === 'native'
      const host = native
        ? (byAgent.get(a.claw.name) ?? a.claw.name)
        : a.gateway.id
      const key = a.kind + ':' + host
      if (!groups.has(key))
        groups.set(key, {
          title: native ? host : a.gateway.name,
          Icon: native ? Cloud : Laptop,
          items: [],
        })
      groups.get(key)!.items.push(a)
    }
  } else {
    for (const [key, title, Icon] of lanes) {
      const items = shown.filter((a) => signal(a) === key)
      if (items.length) groups.set(key, { title, Icon, items })
    }
  }
  return (
    <div className='grouped-gallery'>
      {Array.from(groups, ([key, { title, Icon, items }]) => (
        <section key={key} data-group={sort === 'status' ? key : undefined}>
          <h2 className='wrap-anywhere'>
            <Icon aria-hidden size={17} />
            {title}
            <span>{items.length}</span>
          </h2>
          {gallery(items)}
        </section>
      ))}
    </div>
  )
}

const statuses: { key: Filter; label: string; dot?: string }[] = [
  { key: 'all', label: 'All agents' },
  { key: 'online', label: 'Online', dot: 'bg-ok' },
  { key: 'updating', label: 'Updating', dot: 'bg-warn' },
  { key: 'offline', label: 'Offline', dot: 'bg-destructive' },
  { key: 'unknown', label: 'Status unknown', dot: 'bg-muted-foreground' },
]

const orders = [
  { key: 'default', label: 'None' },
  { key: 'status', label: 'Status' },
  { key: 'machine', label: 'Machine' },
  { key: 'host', label: 'Host' },
] as const
type NameOrder = 'off' | 'asc' | 'desc'
type Sort = (typeof orders)[number]['key']

function Picker<T extends string>({
  title,
  value,
  options,
  change,
}: {
  title: string
  value: T
  options: readonly { key: T; label: string; dot?: string; count?: number }[]
  change: (key: T) => void
}) {
  const active = options.find((o) => o.key === value)!
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant='ghost'
          className='h-9 w-full justify-between rounded-lg px-2 font-normal data-[state=open]:bg-accent'
        >
          {title}
          <span className='flex items-center gap-2 text-muted-foreground'>
            {active.dot && (
              <span className={cn('size-1.5 rounded-full', active.dot)} />
            )}
            {active.label} <ChevronDown className='size-3.5' />
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' className='w-48 rounded-xl'>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(v) => change(v as T)}
          aria-label={title}
        >
          {options.map((o) => (
            <DropdownMenuRadioItem
              key={o.key}
              value={o.key}
              className='gap-2 rounded-lg py-2'
            >
              {o.label}
              {o.count != null && (
                <span className='ms-auto flex items-center gap-2 text-muted-foreground tabular-nums'>
                  {o.dot && (
                    <span className={cn('size-1.5 rounded-full', o.dot)} />
                  )}
                  {o.count}
                </span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function FilterSort({
  nameOrder,
  onNameOrder,
  placement,
  filter,
  onFilter,
  counts,
  sort,
  onSort,
}: {
  nameOrder: NameOrder
  onNameOrder: (order: NameOrder) => void
  placement?: {
    kind: 'All' | 'Cloud' | 'Local'
    cloud: number
    local: number
    change: (kind: 'All' | 'Cloud' | 'Local') => void
  }
  filter: Filter
  onFilter: (f: Filter) => void
  counts: Record<Filter, number>
  sort: Sort
  onSort: (s: Sort) => void
}) {
  const changed =
    nameOrder !== 'off' ||
    (placement && placement.kind !== 'All') ||
    filter !== 'all' ||
    sort !== 'default'
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant='ghost'
          size='icon'
          title='Filter & sort'
          aria-label='Filter & sort'
          className={cn(
            'relative shrink-0 text-muted-foreground data-[state=open]:bg-accent',
            changed && 'bg-accent text-strong'
          )}
        >
          <ListFilter />
          {changed && (
            <span className='absolute end-1 top-1 size-1.5 rounded-full bg-primary' />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align='end'
        aria-label='Filter & sort'
        collisionPadding={12}
        sideOffset={6}
        className='max-h-[var(--radix-popover-content-available-height)] w-64 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl p-1.5 shadow-xl'
      >
        <h3 className='px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground uppercase'>
          Filters
        </h3>
        {placement && (
          <Picker
            title='Run on'
            value={placement.kind}
            change={placement.change}
            options={[
              {
                key: 'All',
                label: 'All',
                count: placement.local + placement.cloud,
              },
              { key: 'Cloud', label: 'Cloud', count: placement.cloud },
              { key: 'Local', label: 'Local', count: placement.local },
            ]}
          />
        )}
        <Picker
          title='Status'
          value={filter}
          options={statuses
            .filter(
              (o) =>
                o.key !== 'updating' ||
                counts.updating > 0 ||
                filter === 'updating'
            )
            .map((o) => ({ ...o, count: counts[o.key] }))}
          change={onFilter}
        />
        <h3 className='mx-2 mt-1 border-t pt-2 pb-1 text-xs font-medium text-muted-foreground uppercase'>
          Display
        </h3>
        <Button
          variant='ghost'
          className='h-9 w-full justify-between rounded-lg px-2 font-normal'
          aria-label={
            'Sort names ' +
            (nameOrder === 'off' ? 'off' : nameOrder === 'asc' ? 'A–Z' : 'Z–A')
          }
          onClick={() =>
            onNameOrder(
              nameOrder === 'off' ? 'asc' : nameOrder === 'asc' ? 'desc' : 'off'
            )
          }
        >
          Sort names
          <span
            className={cn(
              'flex items-center gap-2',
              nameOrder === 'off' ? 'text-muted-foreground' : 'text-primary'
            )}
          >
            {nameOrder === 'off' ? 'Off' : nameOrder === 'asc' ? 'A–Z' : 'Z–A'}
            {nameOrder === 'desc' ? <ArrowDownZA /> : <ArrowDownAZ />}
          </span>
        </Button>
        <Picker
          title='Group by'
          value={sort}
          options={orders}
          change={onSort}
        />
        <div className='mx-2 my-1 border-t' />
        <Button
          variant='ghost'
          disabled={!changed}
          className='h-9 w-full justify-start rounded-lg px-2 font-normal'
          onClick={() => {
            placement?.change('All')
            onFilter('all')
            onNameOrder('off')
            onSort('default')
          }}
        >
          <RotateCcw className='size-4 text-muted-foreground' />
          Reset all
        </Button>
      </PopoverContent>
    </Popover>
  )
}
