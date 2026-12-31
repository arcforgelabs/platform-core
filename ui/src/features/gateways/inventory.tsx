import { useContext, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import {
  Cpu,
  Activity,
  PanelRightOpen,
  PanelLeft,
  RotateCw,
  Check,
  ListFilter,
  ChevronRight,
  X,
  HardDrive,
  MemoryStick,
  Monitor,
  Search,
  Server,
  DatabaseBackup,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import { ApiError, getJson, useMe } from '@/lib/api'
import { consolePreview } from '@/lib/console-preview'
import { cn } from '@/lib/utils'
import { useDrawerLayout } from '@/hooks/use-mobile'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@/components/ui/popover'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { useSectionPanel } from '@/components/layout/section-panel'
import { useOrganisation } from '@/components/layout/use-organisation'
import { QueryView } from '@/components/page'
import { GatewayContext, type Picker } from './context'
import { DesktopAccess } from './desktop-access'
import { ManagedHealth } from './managed-health'
import { type Agent, systemName, useSystemAgents } from './system-access'
import { AgentGroup } from './system-agents'
import { SystemStatistics, type SystemSpec } from './system-statistics'

type Machine = NonNullable<Picker['machines']>[number]
type Computer = {
  spec?: SystemSpec
  computerId: string
  label: string
  backupClawId: string | null
  capabilities: { resourceHistory: false; desktop: false }
  history: null
  desktop: null
}
type Device = {
  id: string
  name: string
  group: string
  agents?: Agent[]
  spec?: SystemSpec
  host?: string
} & ({ machine: Machine } | { record: Computer })

export function SystemsWorkspace() {
  const data = useContext(GatewayContext)
  return (
    <>
      <Header title='Systems' />
      <Main fluid>
        {!data ? (
          <ManagedInventory />
        ) : data.denied || data.unavailable || !data.machines ? (
          <div className='mx-auto max-w-5xl'>
            <h1 className='console-page-title text-xl'>Systems</h1>
            <p role='status' className='mt-4 text-muted-foreground'>
              System information is unavailable.
            </p>
          </div>
        ) : (
          <Inventory
            key={JSON.stringify([
              data.accountId,
              data.actorId,
              data.grantRevision,
            ])}

            devices={data.machines.map((machine) => ({
              id: JSON.stringify(machine.target),
              name: machine.target.nodeId ?? machine.target.computerId,
              group: machine.target.nodeId ? 'Paired nodes' : 'Gateways',
              machine,
            }))}
          />
        )}
      </Main>
    </>
  )
}

function ManagedInventory() {
  const me = useMe()
  const { requested: account } = useOrganisation()
  return (
    <QueryView query={me} what='Organisations'>
      {(viewer) => {
        const accounts = viewer.accounts ?? []
        const active =
          account === undefined
            ? accounts[0]
            : accounts.find((a) => a.id === account)
        return (
          <div className='space-y-4'>
            {!accounts.length ? (
              <p role='status'>No organisation is available.</p>
            ) : !active ? (
              <p role='status'>
                This organisation is unavailable. Select another organisation.
              </p>
            ) : (
              <AccountInventory
                key={JSON.stringify([viewer.uid ?? viewer.email, active.id])}
                viewer={viewer.uid ?? viewer.email}
                account={active.id}
              />
            )}
          </div>
        )
      }}
    </QueryView>
  )
}
function AccountInventory({
  viewer,
  account,
}: {
  viewer: string
  account: string
}) {
  const client = useQueryClient()
  const agents = useSystemAgents(account, viewer)
  const query = useQuery({
    queryKey: ['systems', viewer, account],
    gcTime: 0,
    retry: false,
    refetchInterval: 60000,
    queryFn: async () => {
      const response = await getJson<{
        accountId: string
        computers: Computer[]
      }>('/api/accounts/' + encodeURIComponent(account) + '/systems')
      if (response.accountId !== account || !Array.isArray(response.computers))
        throw Error('Invalid inventory')
      return response.computers
    },
  })
  if (query.error) {
    const restricted =
      query.error instanceof ApiError && [403, 404].includes(query.error.status)
    return (
      <p role='alert'>
        {restricted
          ? 'Systems are unavailable for this organisation.'
          : 'The computer list could not be loaded.'}{' '}
        {!restricted && (
          <button className='underline' onClick={() => void query.refetch()}>
            Try again
          </button>
        )}
      </p>
    )
  }
  return (
    <QueryView query={query} what='Computers'>
      {(rows) => (
        <Inventory
          refresh={() => {
            void query.refetch()
            void client.refetchQueries({
              queryKey: ['claws'],
              exact: true,
              type: 'active',
            })
            void client.refetchQueries({
              queryKey: ['backups'],
              exact: true,
              type: 'active',
            })
          }}
          fetching={query.isFetching}
          devices={[
            ...rows.map((record) => ({
              agents: agents?.filter((a) => a.computerId === record.computerId),
              spec: record.spec ?? undefined,
              id: record.computerId,
              name: systemName(record.computerId, record.label, agents),
              group: 'Gateways',
              record,
            })),
          ]}
        />
      )}
    </QueryView>
  )
}

const control =
  'flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground disabled:opacity-50 [&>svg]:size-4'
function Inventory({
  devices,
  refresh,
  fetching,
}: {
  devices: Device[]
  refresh?: () => void
  fetching?: boolean
}) {
  const [search, find] = useState('')
  const { device } =
    useSearch({ from: '/_authenticated/systems', shouldThrow: false }) ?? {}
  const [selection, setSelection] = useState<{ link?: string; id: string }>()
  const selected = selection?.link === device ? selection?.id : device
  const { open, setOpen, deviceSlot, preview } = useSectionPanel()
  const drawer = useDrawerLayout()
  const pick = (id: string) => {
    setSelection({ link: device, id })
    if (preview && !drawer) setOpen(true)
  }
  const expand = !drawer && !open && !preview && (
    <button
      className={control}
      aria-label='Expand devices'
      onClick={() => setOpen(true)}
    >
      <PanelLeft />
    </button>
  )
  const [stats, showStats] = useState(true)
  const [details, showDetails] = useState(!consolePreview)
  const [sort, sortBy] = useState('Name')
  const [group, filter] = useState('All')
  const visible = devices
    .filter(
      (d) =>
        (group === 'All' || d.group === group) &&
        [d.name, d.id, d.spec?.os, d.agents?.map((a) => a.label).join(' ')]
          .join(' ')
          .toLowerCase()
          .includes(search.trim().toLowerCase())
    )
    .sort((a, b) =>
      sort === 'Name'
        ? a.name.localeCompare(b.name)
        : b.name.localeCompare(a.name)
    )
  const groups = ['Gateways', 'Paired nodes']
    .map((label) => ({ label, list: visible.filter((d) => d.group === label) }))
    .filter((g) => g.list.length)
  const current = visible.find((d) => d.id === selected) ?? groups[0]?.list[0]
  const related = devices.filter(
    (d) =>
      current && (current.host ? d.id === current.host : d.host === current.id)
  )
  const navigation = (
    <aside aria-label='Devices' className='min-w-0'>
      <div className='flex h-11 items-center gap-0.5 ps-2'>
        <h1 className='me-auto text-sm font-semibold text-strong'>Systems</h1>
        <div className='flex items-center gap-0.5 [&>button]:size-8'>
          <Popover
            onOpenChange={(value) => {
              if (value && preview) setOpen(true)
            }}
          >
            <PopoverTrigger asChild>
              <button
                className={cn(control, 'relative')}
                aria-label='Search systems'
              >
                <Search />
                {search.trim() && (
                  <span
                    aria-hidden
                    className='absolute end-1 top-1 size-1.5 rounded-full bg-primary'
                  />
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent
              align='start'
              collisionPadding={12}
              className='max-w-[calc(100vw-1.5rem)] rounded-xl p-1'
            >
              <label className='relative block'>
                <Search
                  aria-hidden
                  className='pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground'
                />
                <Input
                  type='search'
                  aria-label='Search systems'
                  placeholder='Search systems…'
                  value={search}
                  onChange={(e) => find(e.target.value)}
                  className='h-9 rounded-lg border-transparent bg-card ps-9 shadow-none dark:bg-card'
                />
              </label>
            </PopoverContent>
          </Popover>
          <Popover
            onOpenChange={(value) => {
              if (value && preview) setOpen(true)
            }}
          >
            <PopoverTrigger asChild>
              <button
                className={control}
                aria-label='Filter & sort devices'
                aria-pressed={group !== 'All' || sort !== 'Name'}
              >
                <ListFilter />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align='end'
              className='w-60 divide-y rounded-2xl p-2'
              aria-label='Filter & sort devices'
            >
              {[
                {
                  label: 'Sort by',
                  values: ['Name', 'Name (Z to A)'],
                  chosen: sort,
                  set: sortBy,
                },
                {
                  label: 'Device type',
                  values: ['All', 'Gateways', 'Paired nodes'],
                  chosen: group,
                  set: filter,
                },
              ].map((g) => (
                <div key={g.label} className='py-1'>
                  <p className='px-3 py-2 text-xs text-muted-foreground'>
                    {g.label}
                  </p>
                  {g.values.map((v) => (
                    <button
                      key={v}
                      aria-pressed={g.chosen === v}
                      onClick={() => g.set(v)}
                      className='flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm hover:bg-accent'
                    >
                      {v}
                      {g.chosen === v && <Check size={15} />}
                    </button>
                  ))}
                </div>
              ))}
            </PopoverContent>
          </Popover>
          {refresh && (
            <button
              className={control}
              aria-label='Refresh devices'
              disabled={fetching}
              onClick={refresh}
            >
              <RotateCw
                className={cn(fetching && 'motion-safe:animate-spin')}
              />
            </button>
          )}
          {!drawer && (
            <button
              data-panel-focus
              aria-label={open ? 'Collapse devices' : 'Pin Systems'}
              className={control}
              onClick={() => setOpen(!open)}
            >
              <PanelLeft />
            </button>
          )}
        </div>
      </div>
      {drawer && current && (
        <select
          aria-label='Select a device'
          value={current.id}
          onChange={(e) => pick(e.target.value)}
          className='mt-2 w-full rounded-lg bg-card p-3 text-sm'
        >
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.list.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      )}
      <div hidden={drawer}>
        {groups.map((g) => (
          <nav key={g.label} aria-label={g.label}>
            <h2 className='mt-6 mb-2 flex justify-between px-3 text-xs font-medium text-muted-foreground'>
              {g.label}
              <span>{g.list.length}</span>
            </h2>
            {g.list.map((d) => {
              const Icon = d.group === 'Gateways' ? Server : Monitor
              return (
                <button
                  key={d.id}
                  aria-pressed={current === d}
                  onClick={() => pick(d.id)}
                  className='flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-3 text-start text-sm transition-colors hover:bg-accent/60 aria-pressed:bg-accent'
                >
                  <Icon
                    className={cn(
                      'size-4 shrink-0',
                      current === d ? 'text-primary' : 'text-muted-foreground'
                    )}
                  />
                  <span className='min-w-0 grow'>
                    <span className='block truncate font-medium'>{d.name}</span>
                    {d.agents?.length ? (
                      <span className='block truncate text-xs text-muted-foreground'>
                        {d.agents.map((a) => a.label).join(', ')}
                      </span>
                    ) : null}
                  </span>
                  <span className='truncate text-xs text-muted-foreground'>
                    {d.spec?.os.replace(/ LTS$/, '')}
                  </span>
                </button>
              )
            })}
          </nav>
        ))}
      </div>
    </aside>
  )
  return (
    <div className='flex min-w-0 flex-col gap-5'>
      {drawer
        ? navigation
        : deviceSlot
          ? createPortal(navigation, deviceSlot)
          : null}
      <section className='@container mx-auto w-full min-w-0 space-y-5 wrap-anywhere md:max-w-6xl'>
        {!current ? (
          <div className='flex items-center gap-2'>
            {expand}
            <p role='status'>
              {devices.length
                ? 'No devices match your filters.'
                : 'No devices are visible to you.'}
            </p>
          </div>
        ) : (
          <>
            <header className='flex flex-wrap items-center justify-between gap-3'>
              <div className='min-w-0'>
                <h2 className='console-page-title'>{current.name}</h2>
                <p className='mt-1 text-sm text-muted-foreground'>
                  {[
                    current.group === 'Gateways' ? 'Gateway' : 'Paired node',
                    current.spec?.os,
                    'machine' in current && current.machine.target.nodeId
                      ? 'Paired with ' + current.machine.target.computerId
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <div className='flex items-center gap-1'>
                {expand}
                {current.spec && (
                  <>
                    <button
                      aria-pressed={stats}
                      aria-label={stats ? 'Hide statistics' : 'Show statistics'}
                      className={control}
                      onClick={() => showStats(!stats)}
                    >
                      <Activity />
                    </button>
                  </>
                )}
                {'record' in current && (
                  <button
                    className={control}
                    aria-label='Device details'
                    aria-expanded={details}
                    onClick={() => showDetails(!details)}
                  >
                    <PanelRightOpen />
                  </button>
                )}
              </div>
            </header>
            {'machine' in current ? (
              <MachineDetails machine={current.machine} />
            ) : (
              <>
                {
                  <ManagedHealth
                    claw={
                      current.agents?.find(
                        (agent) => agent.art?.name === current.id
                      )?.art
                    }
                    backupId={current.record.backupClawId}
                  />
                }
                {current.spec && stats && (
                  <SystemStatistics key={current.id} spec={current.spec} />
                )}
                <div className='flex flex-col gap-4 @4xl:flex-row'>
                  {consolePreview && (
                    <div className='min-w-0 flex-1'>
                      <DesktopAccess
                        key={current.id}
                        computerId={current.id}
                        label={current.name}
                      />
                    </div>
                  )}
                  {details && (
                    <aside
                      aria-label='Device details'
                      className={cn(
                        'order-first w-full space-y-4 rounded-2xl bg-card p-4 text-sm motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-3 @4xl:order-last @4xl:self-start',
                        consolePreview && '@4xl:w-64'
                      )}
                    >
                      <div className='flex items-center justify-between'>
                        <h3 className='font-semibold'>Device details</h3>
                        <button
                          aria-label='Close details'
                          className={control}
                          onClick={() => showDetails(false)}
                        >
                          <X />
                        </button>
                      </div>
                      <dl className='space-y-3'>
                        {[
                          ['Computer ID', current.id],
                          ['Platform', current.spec?.os],
                          [
                            current.host ? 'Processor' : 'Hosting',
                            current.spec?.location,
                          ],
                          ['CPU', current.spec?.cpu],
                          ['Memory', current.spec && current.spec.ram + ' GB'],
                        ].map(
                          ([label, value]) =>
                            value && (
                              <div
                                className='flex justify-between gap-2'
                                key={label}
                              >
                                <dt className='text-muted-foreground'>
                                  {label}
                                </dt>
                                <dd>{value}</dd>
                              </div>
                            )
                        )}
                      </dl>
                    </aside>
                  )}
                </div>
                <section className='divide-y rounded-2xl bg-card text-sm'>
                  {current.agents?.length ? (
                    <div className='flex flex-wrap items-center gap-3 p-4'>
                      <h3 className='me-auto font-medium'>
                        Agents on this computer
                      </h3>
                      <AgentGroup agents={current.agents} />
                      {current.agents.map((a) => a.label).join(' + ')}
                    </div>
                  ) : null}
                  {related.length > 0 && (
                    <div className='p-4'>
                      <h3 className='mb-2 font-medium'>
                        {current.host ? 'Connected through' : 'Paired nodes'}
                      </h3>
                      {related.map((d) => (
                        <button
                          className='flex w-full items-center gap-3 rounded-lg px-2 py-3 hover:bg-accent'
                          key={d.id}
                          onClick={() => {
                            filter('All')
                            find('')
                            pick(d.id)
                          }}
                        >
                          {d.host ? (
                            <Monitor size={16} />
                          ) : (
                            <Server size={16} />
                          )}
                          {d.name}
                          <span className='ms-auto text-xs text-muted-foreground'>
                            {d.spec?.os}
                          </span>
                          <ChevronRight size={15} />
                        </button>
                      ))}
                    </div>
                  )}
                  {current.record.backupClawId && (
                    <Link
                      className='flex items-center gap-3 rounded-b-2xl p-4 hover:bg-accent'
                      to='/agents'
                      search={{ backup: current.record.backupClawId }}
                    >
                      <DatabaseBackup size={16} />
                      View backups
                      <ChevronRight className='ms-auto' size={15} />
                    </Link>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </section>
    </div>
  )
}
function Metric({
  title,
  value,
  icon: Icon,
}: {
  title: string
  value: string
  icon: typeof Cpu
}) {
  return (
    <div className='min-w-0 rounded-xl border bg-card p-4'>
      <dt className='flex items-center gap-2 text-sm text-muted-foreground'>
        <Icon className='size-4' />
        {title}
      </dt>
      <dd className='mt-3 text-lg font-medium tabular-nums'>{value}</dd>
    </div>
  )
}
function MachineDetails({ machine }: { machine: Machine }) {
  const { metrics, agents, backup } = machine
  const bytes = (n: number | null) =>
    n == null ? 'Unavailable' : (n / 1024 ** 3).toFixed(1) + ' GiB'
  return (
    <>
      {metrics ? (
        <dl className='grid gap-3 sm:grid-cols-3'>
          <Metric
            title='CPU'
            icon={Cpu}
            value={
              metrics.cpuPercent == null
                ? 'Unavailable'
                : metrics.cpuPercent + '%'
            }
          />
          <Metric
            title='Memory'
            icon={MemoryStick}
            value={bytes(metrics.memoryBytes)}
          />
          <Metric
            title='Storage'
            icon={HardDrive}
            value={bytes(metrics.storageBytes)}
          />
        </dl>
      ) : (
        <p className='text-sm text-muted-foreground'>
          Resource measurements are unavailable.
        </p>
      )}
      {!!agents.length && (
        <section className='rounded-xl border bg-card'>
          <h3 className='px-4 py-3 text-sm font-medium'>
            Agents on this computer
          </h3>
          {agents.map((a) => (
            <div className='border-t px-4 py-3 text-sm' key={a.agentId}>
              {a.upstreamAgentId}
            </div>
          ))}
        </section>
      )}
      {backup && (
        <section className='space-y-2 rounded-xl border bg-card p-4 text-sm'>
          <h3 className='font-medium'>Backups</h3>
          <p>
            Last successful backup ·{' '}
            {backup.lastSuccess == null
              ? 'Unknown'
              : new Date(backup.lastSuccess).toLocaleString()}
          </p>
          <p>
            Retention ·{' '}
            {backup.retentionDays == null
              ? 'Unknown'
              : backup.retentionDays + ' days'}
          </p>
        </section>
      )}
    </>
  )
}
