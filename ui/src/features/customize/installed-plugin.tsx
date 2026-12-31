import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ChevronRight,
  Settings,
  Boxes,
  KeyRound,
  ExternalLink,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingItems } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { DocumentPreview } from './template-browser'
import { ToolIcon } from './tool-icon'
import type { Tool } from './tool-workspace'

type Metadata = Pick<
  Tool,
  'summary' | 'capabilities' | 'categories' | 'version'
> & {
  publisher?: string
  handle?: string
  readme?: string
  repository?: string
  scan?: string
  credentials?: string[]
  downloads?: number
  updated?: number
  published?: number
}
const date = (time: number) =>
  new Date(time).toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
export function InstalledPlugin({
  tool,
  agent,
  account,
  name,
  disabled,
  enabled,
  canEnable,
  error,
  toggle,
  uninstall,
}: {
  tool: Tool
  agent: string
  account: string
  name: string
  disabled: boolean
  enabled: boolean
  canEnable: boolean
  error: React.ReactNode
  toggle: (on: boolean) => void
  uninstall: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const remote = tool.ref.startsWith('@')
  const details = useQuery({
    queryKey: ['clawhub-plugin', tool.ref, tool.version],
    enabled: remote,
    staleTime: 60000,
    retry: false,
    queryFn: async ({ signal }): Promise<Metadata> => {
      const params = new URLSearchParams({ ref: tool.ref })
      if (tool.version) params.set('version', tool.version)
      const r = await fetch('/api/preview/clawhub-plugin?' + params, { signal })
      if (!r.ok) throw Error('Plugin details unavailable')
      return r.json()
    },
  })
  const data = details.data
  const capabilities = data?.capabilities ?? tool.capabilities
  const categories = data?.categories ?? tool.categories
  const heading = 'mb-2.5 text-sm text-muted-foreground'
  const fields = [
    ['Installed version', tool.version],
    ['Updated', data?.updated && date(data.updated)],
    ['Published', data?.published && date(data.published)],
    ['Downloads', data?.downloads?.toLocaleString('en-AU')],
    ['Agent', name],
    ['Installation', 'Shared gateway'],
  ]
  return (
    <article className='pt-1 pb-8'>
      <nav aria-label='Breadcrumb' className='flex items-center gap-2 text-sm'>
        <Link
          to='/customize'
          search={{ account, agent, section: 'plugins' }}
          className='text-muted-foreground hover:text-foreground'
        >
          Plugins
        </Link>
        <ChevronRight className='size-3 shrink-0 text-muted-foreground' />
        <span className='truncate'>{tool.label}</span>
      </nav>
      <header className='flex flex-wrap items-center gap-4 border-b pt-5 pb-7'>
        <div className='grid size-16 shrink-0 place-items-center rounded-2xl bg-card'>
          <ToolIcon large id={tool.ref} label={tool.label} icon={tool.icon} />
        </div>
        <div className='min-w-0 flex-1 basis-48'>
          <h1 className='text-2xl font-semibold tracking-tight wrap-anywhere'>
            {tool.label}
          </h1>
          <p className='mt-1 text-sm text-muted-foreground'>
            {data?.publisher}{' '}
            {remote
              ? '@' + (data?.handle ?? tool.ref.split('/')[0].slice(1))
              : 'Local plugin'}
          </p>
        </div>
        <div className='flex flex-wrap items-center gap-3'>
          <Button
            variant='secondary'
            disabled={disabled}
            onClick={() => setConfirm(!confirm)}
          >
            {confirm ? 'Cancel' : 'Uninstall'}
          </Button>
          <label className='flex items-center gap-2 border-s ps-3 text-sm text-muted-foreground'>
            {enabled ? 'Enabled' : 'Disabled'}
            <Switch
              aria-label={'Enable ' + tool.label + ' for ' + name}
              disabled={disabled || !canEnable}
              checked={enabled}
              onCheckedChange={toggle}
            />
          </label>
          <Link
            aria-label='Agent settings'
            title='Agent settings'
            to='/customize'
            search={{ account, agent, section: 'settings' }}
            className='grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground'
          >
            <Settings size={16} />
          </Link>
        </div>
      </header>
      {confirm && (
        <div className='mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card p-4 text-sm'>
          Uninstall {tool.label} for all agents on this gateway?
          <Button variant='destructive' disabled={disabled} onClick={uninstall}>
            Confirm uninstall
          </Button>
        </div>
      )}
      {error}
      <div className='mt-7 grid gap-10 lg:grid-cols-[minmax(0,1fr)_15rem] lg:gap-14'>
        <div className='min-w-0 space-y-8'>
          <p className='leading-relaxed wrap-anywhere'>
            {data?.summary ||
              tool.summary ||
              'Shared by all agents on this gateway.'}
          </p>
          {remote && details.isPending && (
            <LoadingItems label='Loading plugin details' count={2} />
          )}
          {details.isError && (
            <p role='status' className={heading}>
              ClawHub unavailable.{' '}
              <Button variant='ghost' onClick={() => void details.refetch()}>
                Retry
              </Button>
            </p>
          )}
          {!!data?.credentials?.length && (
            <section>
              <h2 className={heading}>Credentials</h2>
              {data.credentials.map((key) => (
                <div
                  className='mb-2 flex items-center gap-3 rounded-2xl bg-card p-5 text-sm'
                  key={key}
                >
                  <KeyRound size={16} />
                  {key}
                </div>
              ))}
            </section>
          )}
          {!!capabilities?.length && (
            <section>
              <h2 className={heading}>Capabilities</h2>
              <ul className='space-y-2'>
                {capabilities.map((c) => (
                  <li
                    key={c.name}
                    className='flex items-center gap-4 rounded-2xl bg-card p-4 text-sm'
                  >
                    <span className='grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground'>
                      <Boxes size={16} />
                    </span>
                    <div className='wrap-anywhere'>
                      <div className='font-semibold capitalize'>{c.name}</div>
                      {c.description && (
                        <p className='mt-0.5 text-muted-foreground'>
                          {c.description}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data?.readme && (
            <DocumentPreview title='Readme' text={data.readme} summary='' />
          )}
        </div>
        <dl className='space-y-6 text-sm wrap-anywhere'>
          {data?.scan && (
            <div>
              <dt className={heading}>Security scan</dt>
              <dd className='capitalize'>{data.scan}</dd>
            </div>
          )}
          {fields.map(
            ([label, value]) =>
              value && (
                <div key={label}>
                  <dt className={heading}>{label}</dt>
                  <dd>{value}</dd>
                </div>
              )
          )}
          {!!categories?.length && (
            <div>
              <dt className={heading}>Categories</dt>
              <dd className='flex flex-wrap gap-1'>
                {categories.map((c) => (
                  <span
                    key={c}
                    className='rounded-lg bg-card px-2 py-1 text-xs capitalize'
                  >
                    {c.replace(/-/g, ' ')}
                  </span>
                ))}
              </dd>
            </div>
          )}
          {data?.repository && (
            <div>
              <dt className={heading}>Repository</dt>
              <dd>
                <a
                  className='hover:underline'
                  href={'https://github.com/' + data.repository}
                  target='_blank'
                  rel='noreferrer'
                >
                  {data.repository} <ExternalLink className='inline size-3' />
                </a>
              </dd>
            </div>
          )}
        </dl>
      </div>
    </article>
  )
}
