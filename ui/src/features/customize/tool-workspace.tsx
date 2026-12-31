import { useEffect, useState } from 'react'
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { Check, ChevronRight, Plug, Search, Sparkles } from 'lucide-react'
import { sendJson, useClaws } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectValue,
  SelectTrigger,
  SelectItem,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { AgentAvatar } from '@/components/agent-avatar'
import type { fetchCustomize } from './client'
import { InstalledPlugin } from './installed-plugin'
import { ToolIcon } from './tool-icon'

export type Tool = {
  capabilities?: { name: string; description?: string }[]
  kind: 'plugin' | 'skill'
  ref: string
  label: string
  icon?: string
  summary?: string
  version?: string
  categories?: string[]
}
export type LocalTools = {
  catalog: Tool[]
  models: string[]
  model: string
  blocked: string[]
}

type HubPage = { tools: Tool[]; categories: string[]; nextCursor?: string }
async function fetchTools(
  params: URLSearchParams,
  signal: AbortSignal
): Promise<HubPage> {
  const response = await fetch('/api/preview/clawhub-tools?' + params, {
    signal,
  })
  if (!response.ok) throw Error('Catalogue unavailable')
  const data = await response.json()
  if (!Array.isArray(data?.tools) || !Array.isArray(data.categories))
    throw Error('Invalid catalogue')
  return data
}
type Page = NonNullable<Awaited<ReturnType<typeof fetchCustomize>>>
export function ToolWorkspace({
  picker,
  page,
  tools,
  section,
  name,
}: {
  picker: React.ReactNode
  page: Page
  tools: LocalTools
  section: string
  name: string
}) {
  const { view, accountId } = page
  const { agentId, gatewayId } = view.target
  const claw = useClaws().data?.find(
    (c) => c.name === agentId && c.account === accountId
  )
  const [query, setQuery] = useState('')
  const [installedOnly, setInstalled] = useState(false)
  const [category, setCategory] = useState('all')
  const [detail, setDetail] = useState<string>()
  const { hash } = useLocation()
  const navigate = useNavigate()
  const client = useQueryClient()

  const plugin = section !== 'skills'
  const kind = plugin ? 'plugin' : 'skill'
  const [q, setQ] = useState('')
  const term = query.trim()
  useEffect(() => {
    const timer = setTimeout(() => setQ(term), 300)
    return () => clearTimeout(timer)
  }, [term])
  const pluginPage = section === 'plugins' && hash.startsWith('plugin-')
  const live = useInfiniteQuery({
    queryKey: ['clawhub-tools', kind, q, category],
    enabled:
      !pluginPage && section !== 'settings' && !installedOnly && q === term,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      fetchTools(
        new URLSearchParams({
          kind,
          q,
          category: category === 'all' ? '' : category,
          cursor: pageParam,
        }),
        signal
      ),
    getNextPageParam: (last) => last.nextCursor || undefined,
    staleTime: 60000,
    retry: false,
  })
  const mutation = useMutation({
    mutationFn: (body: { kind: string; ref: string; on?: boolean }) =>
      sendJson('POST', '/api/accounts/' + accountId + '/customize', {
        ...body,
        agent: agentId,
        gateway: gatewayId,
      }),
    onSuccess: async () => {
      await client.invalidateQueries({
        queryKey: ['customize-view', accountId],
      })
    },
  })
  const error = mutation.isError && (
    <p role='alert' className='text-sm text-destructive'>
      Couldn't save changes. Please try again.
    </p>
  )
  const disabled = !view.canDraftName || mutation.isPending
  const labelFor = (id: string) =>
    tools.catalog.find((t) => t.kind === 'plugin' && t.ref === id)?.label ?? id
  if (section === 'settings')
    return (
      <div className='grid gap-6'>
        <div className='divide-y rounded-2xl bg-card px-5 text-sm'>
          <div className='flex items-center gap-3 py-4'>
            {claw && (
              <AgentAvatar claw={claw} className='size-10 object-contain' />
            )}
            <strong className='truncate'>{name}</strong>
          </div>
          <div className='flex flex-wrap items-center justify-between gap-2 py-4'>
            Primary model
            <Select
              value={tools.model}
              disabled={disabled}
              onValueChange={(ref) => mutation.mutate({ kind: 'model', ref })}
            >
              <SelectTrigger
                className='border-none bg-transparent shadow-none'
                aria-label='Primary model'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {tools.models.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <section>
          <h2 className='mb-1 font-semibold'>Tool access</h2>
          <p className='mb-4 text-sm text-muted-foreground'>
            Changes apply only to {name}. Plugins stay installed.
          </p>
          <ul className='divide-y rounded-2xl bg-card px-5'>
            {view.plugins?.data.map((p) => (
              <li key={p.id} className='flex items-center gap-3 py-4 text-sm'>
                <Plug className='size-4 shrink-0 text-muted-foreground' />
                <span className='min-w-0 flex-1 wrap-anywhere'>
                  {labelFor(p.id)}
                </span>
                <Switch
                  aria-label={labelFor(p.id)}
                  checked={!tools.blocked.includes(p.id)}
                  disabled={disabled || view.plugins?.stale || !p.enabled}
                  onCheckedChange={(on) =>
                    mutation.mutate({ kind: 'access', ref: p.id, on })
                  }
                />
              </li>
            ))}
          </ul>
          {!view.plugins?.data.length && (
            <p className='text-sm'>
              {view.plugins
                ? 'No plugins installed.'
                : 'Plugin inventory unavailable.'}
            </p>
          )}
        </section>
        {error}
      </div>
    )

  const Icon = plugin ? Plug : Sparkles
  const report = plugin ? view.plugins : view.skills
  const installed = new Set(report?.data.map((item) => item.id))

  const remote =
    term === q && !installedOnly
      ? (live.data?.pages.flatMap((p) => p.tools) ?? [])
      : []
  const available = new Map(remote.map((t) => [t.ref, t]))
  const catalog = tools.catalog.filter((t) => t.kind === kind)
  const items: Tool[] = [
    ...[...installed].map<Tool>(
      (ref) =>
        catalog.find((t) => t.ref === ref) ??
        available.get(ref) ?? { kind, ref, label: ref }
    ),
    ...[...available.values()].filter((t) => !installed.has(t.ref)),
  ]
  const overview = client.getQueryData<InfiniteData<HubPage>>([
    'clawhub-tools',
    kind,
    '',
    'all',
  ])
  const categories = [
    ...new Set([
      category,
      ...(overview?.pages[0]?.categories ?? []),
      ...catalog.flatMap((t) => t.categories ?? []),
    ]),
  ]
    .filter((c) => c !== 'all')
    .sort()
  const filtered = items.filter(
    (t) =>
      available.has(t.ref) ||
      ((category === 'all' || t.categories?.includes(category)) &&
        [t.label, t.summary, t.ref]
          .join(' ')
          .toLowerCase()
          .includes(term.toLowerCase()))
  )
  const loading = !installedOnly && (term !== q || live.isPending)
  const active = items.find(
    (t) =>
      t.ref ===
      (detail ??
        (plugin && hash.startsWith('plugin-') ? hash.slice(7) : undefined))
  )
  const close = () => {
    setDetail(undefined)
    if (hash)
      void navigate({
        to: '/customize',
        search: {
          account: accountId,
          agent: agentId,
          section: plugin ? 'plugins' : 'skills',
        },
        hash: '',
        replace: true,
      })
  }

  if (pluginPage) {
    const ref = hash.slice(7)
    const tool = items.find((t) => t.ref === ref && installed.has(ref))
    if (!tool)
      return (
        <div className='space-y-3'>
          <Button variant='ghost' onClick={close}>
            Back to Plugins
          </Button>
          <p>This plugin is unavailable for this agent.</p>
        </div>
      )
    const entry = view.plugins?.data.find((p) => p.id === ref)
    return (
      <InstalledPlugin
        key={ref}
        tool={tool}
        agent={agentId}
        account={accountId}
        name={name}
        disabled={disabled || !entry || !!view.plugins?.stale}
        enabled={!!entry?.enabled && !tools.blocked.includes(ref)}
        canEnable={!!entry?.enabled}
        error={error}
        toggle={(on) => mutation.mutate({ kind: 'access', ref, on })}
        uninstall={() =>
          mutation.mutate(
            { kind: 'plugin', ref, on: false },
            { onSuccess: close }
          )
        }
      />
    )
  }
  const context = plugin
    ? 'Shared by all agents on this gateway.'
    : 'Available to ' + name + '.'
  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-center gap-3'>
        <label className='relative min-w-0 flex-1 basis-56'>
          <Search className='absolute start-3 top-2.5 size-4 text-muted-foreground' />
          <Input
            className='rounded-xl border-transparent bg-card ps-9 dark:bg-card'
            type='search'
            aria-label={'Search ' + kind + 's'}
            placeholder={'Search ' + kind + 's...'}
            maxLength={100}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {picker}
        {categories.length > 0 && (
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger
              aria-label='Category'
              className='rounded-xl capitalize'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>All categories</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c} value={c} className='capitalize'>
                  {c.replace(/-/g, ' ')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      <div className='flex items-center gap-6 border-b text-sm'>
        {['All', 'Installed'].map((label, i) => (
          <button
            type='button'
            key={label}
            aria-pressed={installedOnly === !!i}
            className='border-b-2 border-transparent pb-3 text-muted-foreground hover:text-foreground aria-pressed:border-primary aria-pressed:text-foreground'
            onClick={() => setInstalled(!!i)}
          >
            {label}
            {i === 1 && report && (
              <span className='ms-2 text-xs text-muted-foreground'>
                {installed.size}
              </span>
            )}
          </button>
        ))}
      </div>
      {(!report || report.stale) && (
        <p role='status'>Inventory {report ? 'out of date' : 'unavailable'}</p>
      )}
      {[true, false].map((added) => {
        const rows = filtered.filter((t) => installed.has(t.ref) === added)
        return rows.length ? (
          <section key={String(added)}>
            <h2 className='mb-3 text-base font-semibold'>
              {added ? 'Installed' : 'Discover'}
            </h2>
            <ul className='grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-2'>
              {rows.map((t) => (
                <li className='min-w-0' key={t.ref}>
                  <button
                    className='flex h-full w-full items-center gap-3 rounded-2xl bg-card p-4 text-start transition-colors hover:bg-muted'
                    onClick={() => {
                      mutation.reset()
                      if (plugin && added) {
                        void navigate({
                          to: '/customize',
                          search: {
                            account: accountId,
                            agent: agentId,
                            section: 'plugins',
                          },
                          hash: 'plugin-' + t.ref,
                        })
                      } else setDetail(t.ref)
                    }}
                  >
                    <span className='grid size-10 shrink-0 place-items-center rounded-xl bg-background/60'>
                      <ToolIcon
                        id={t.ref}
                        label={t.label}
                        icon={t.icon}
                        large
                      />
                    </span>
                    <span className='min-w-0 flex-1 text-sm'>
                      <span className='block truncate font-medium'>
                        {t.label}
                      </span>
                      <span className='mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground'>
                        {t.summary ||
                          (plugin
                            ? 'Gateway plugin'
                            : name + ' \u00b7 Workspace skill')}
                      </span>
                    </span>
                    {added ? (
                      <Check className='size-4 shrink-0 text-muted-foreground' />
                    ) : (
                      <ChevronRight className='size-4 shrink-0 text-muted-foreground' />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null
      })}

      {loading && (
        <p role='status' className='text-sm text-muted-foreground'>
          Searching ClawHub...
        </p>
      )}
      {!installedOnly &&
        !loading &&
        (live.isError ? (
          <div role='status' className='text-sm text-muted-foreground'>
            ClawHub unavailable.{' '}
            <Button
              variant='ghost'
              onClick={() =>
                void (live.isFetchNextPageError
                  ? live.fetchNextPage()
                  : live.refetch())
              }
            >
              Retry
            </Button>
          </div>
        ) : (
          live.hasNextPage && (
            <Button
              variant='outline'
              disabled={live.isFetchingNextPage}
              onClick={() => void live.fetchNextPage()}
            >
              Load more
            </Button>
          )
        ))}
      {!loading && (installedOnly || !live.isError) && !filtered.length && (
        <p className='py-8 text-center text-sm text-muted-foreground'>
          No matching {kind}s
        </p>
      )}
      <Dialog
        open={!!active}
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        {active && (
          <DialogContent className='max-h-[85dvh] overflow-y-auto rounded-2xl'>
            <DialogTitle className='flex items-center gap-3 pe-6 wrap-anywhere'>
              <Icon className='size-5 shrink-0' />
              {active.label}
            </DialogTitle>
            <DialogDescription>{context}</DialogDescription>
            {active.summary && <p className='text-sm'>{active.summary}</p>}
            {active.ref.startsWith('@') && (
              <p className='text-xs wrap-anywhere text-muted-foreground'>
                {active.ref} {active.version}
              </p>
            )}
            {error}
            <Button
              disabled={disabled || !report || report.stale}
              variant={installed.has(active.ref) ? 'outline' : 'default'}
              onClick={() =>
                mutation.mutate(
                  { kind, ref: active.ref, on: !installed.has(active.ref) },
                  { onSuccess: close }
                )
              }
            >
              {installed.has(active.ref)
                ? 'Remove'
                : plugin
                  ? 'Install'
                  : 'Add skill'}
            </Button>
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}
