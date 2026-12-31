import { useState, useContext } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearch, useNavigate } from '@tanstack/react-router'
import {
  ArrowLeft,
  ChevronDown,
  Package,
  ArrowRight,
  ChevronRight,
  Search,
  LayoutTemplate,
  Plus,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LoadingItems } from '@/components/ui/skeleton'
import { useOrganisation } from '@/components/layout/use-organisation'
import { OpenClawMark } from '@/components/openclaw-mark'
import { Page } from '@/components/page'
import { TemplateContext } from '../onboarding/template-draft'
import './template-browser.css'

type Entry = {
  id: string
  version: string
  name: string
  publisher: string
  downloads?: number
  updatedAt?: number
  summary: string
  icon?: string
  categories: string[]
}
export type Release = Entry & {
  usable: boolean
  files?: number
  includes?: string[]
  soul?: string
  dependencies?: { kind: string; label: string; version?: string }[]
}
const categories = [
  'Engineering',
  'Operations',
  'Household',
  'Entertainment',
  'Travel',
  'Productivity',
  'Research',
  'Health',
  'Sales',
  'Product',
  'Other',
]
const endpoint = '/api/preview/clawhub-templates'
async function read<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error('Unavailable')
  return res.json()
}
function Icon({ item }: { item: Entry }) {
  const [failed, fail] = useState(false)
  return (
    <span className='template-icon'>
      {!failed &&
      item.icon?.match(
        /^\/api\/preview\/clawhub-template-icons\/[a-f0-9]{64}$/
      ) ? (
        <img alt='' src={item.icon} onError={() => fail(true)} />
      ) : (
        <LayoutTemplate />
      )}
    </span>
  )
}
export function TemplateBrowser({ picker }: { picker: React.ReactNode }) {
  const { draft, save } = useContext(TemplateContext)
  const { active } = useOrganisation()
  const account =
    active?.role === 'owner' && (!draft || draft.account === active.id)
      ? active
      : undefined
  const navigate = useNavigate()
  const [category, filter] = useState('All')
  const [query, search] = useState('')
  const location = useSearch({ from: '/_authenticated/customize' })
  const open = (entry?: Entry) =>
    void navigate({
      to: '/customize',
      search: { ...location, section: 'templates', template: entry?.id },
    })
  const catalog = useQuery({
    queryKey: ['official-templates'],
    queryFn: async () =>
      (await read<{ templates: Entry[] }>(endpoint)).templates,
    retry: false,
    staleTime: 60_000,
  })
  const item = catalog.data?.find((t) => t.id === location.template)
  const detail = useQuery({
    queryKey: ['official-template', item],
    enabled: !!item,
    retry: false,
    queryFn: async () => {
      if (!item) throw new Error()
      const { template } = await read<{ template: Release }>(
        endpoint +
          '?' +
          new URLSearchParams({ id: item.id, version: item.version })
      )
      if (template.id !== item.id || template.version !== item.version)
        throw new Error()
      return template
    },
  })
  function resume(selected?: Release, reset = false) {
    if (!account) return
    const identity = draft?.identity ?? { name: '', avatar: '' }
    save({
      account: account.id,
      review: draft?.review,
      identity: selected
        ? {
            name: identity.name.trim() || selected.name.slice(0, 40),
            avatar:
              identity.avatar ||
              (selected.icon?.match(
                /^\/api\/preview\/clawhub-template-icons\/[a-f0-9]{64}$/
              )
                ? selected.icon
                : ''),
            template: selected,
          }
        : reset
          ? { ...identity, template: undefined }
          : identity,
    })
    void navigate({
      to: '/create-agent',
      search: { account: account.id },
      replace: true,
    })
  }
  const release = detail.data
  const groups = categories
    .map((label) => ({
      label,
      items: (catalog.data ?? []).filter((t) =>
        label === 'Other'
          ? !t.categories.some((c) =>
              categories.includes(c.charAt(0).toUpperCase() + c.slice(1))
            )
          : t.categories.includes(label.toLowerCase())
      ),
    }))
    .filter((g) => g.items.length)
  const results = groups
    .filter((g) => category === 'All' || category === g.label)
    .map((g) => ({
      ...g,
      items: g.items.filter((t) =>
        [t.name, t.publisher, t.summary, ...t.categories]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase().trim())
      ),
    }))
    .filter((g) => g.items.length)
  return (
    <Page
      title='Templates'
      plainHeader
      hideHeading={!!item}
      actions={
        <div className='flex flex-wrap gap-2'>
          {draft ? (
            <Button
              variant='ghost'
              size='sm'
              disabled={!account}
              onClick={() => resume()}
            >
              <ArrowLeft /> Back to draft
            </Button>
          ) : null}
          {!item && account && (
            <Button
              variant='outline'
              size='sm'
              onClick={() => resume(undefined, true)}
            >
              <Plus /> Default agent
            </Button>
          )}
        </div>
      }
    >
      <section className='template-setup-page min-w-0'>
        {item ? (
          <article className='template-detail'>
            <nav
              aria-label='Breadcrumb'
              className='flex items-center gap-2 text-sm text-muted-foreground'
            >
              <button
                className='hover:text-foreground'
                onClick={() => open(undefined)}
              >
                Templates
              </button>
              <ChevronRight aria-hidden className='size-3' />
              <span aria-current='page' className='truncate text-foreground'>
                {item.name}
              </span>
              {draft && (
                <button className='ms-auto shrink-0' onClick={() => resume()}>
                  Back to draft
                </button>
              )}
            </nav>
            <header className='flex flex-wrap items-center gap-4 border-b py-5'>
              <Icon item={item} />
              <div className='min-w-0 flex-1 basis-40'>
                <h2 className='text-2xl font-semibold tracking-tight text-strong'>
                  {item.name}
                </h2>
                <div className='mt-1 flex items-center gap-1.5 text-sm text-muted-foreground'>
                  <OpenClawMark outline className='size-4' />
                  {item.publisher}
                </div>
              </div>
              {account && (
                <Button
                  className='w-full @lg/content:w-auto'
                  disabled={!release?.usable}
                  onClick={() => resume(release)}
                >
                  Use template <ArrowRight />
                </Button>
              )}
            </header>
            <div className='grid items-start gap-8 pt-7 @3xl/content:grid-cols-[minmax(0,1fr)_14rem] @3xl/content:gap-16'>
              <div className='min-w-0 space-y-6'>
                <p className='text-[15px] leading-6'>{item.summary}</p>
                {detail.isError ? (
                  <Button
                    variant='outline'
                    onClick={() => void detail.refetch()}
                  >
                    Retry loading release
                  </Button>
                ) : !release ? (
                  <LoadingItems label='Loading release details…' />
                ) : (
                  <>
                    {!release.usable && (
                      <p role='status'>
                        This release is unavailable for setup.
                      </p>
                    )}
                    {release.soul && (
                      <Personality text={release.soul} summary={item.summary} />
                    )}
                    {Array.from(
                      new Set(release.dependencies?.map((t) => t.kind))
                    ).map((kind) => (
                      <section key={kind}>
                        <h3 className='mb-2 text-sm text-muted-foreground capitalize'>
                          {kind}s
                        </h3>
                        <ul className='divide-y rounded-2xl bg-card'>
                          {release.dependencies
                            ?.filter((t) => t.kind === kind)
                            .map((tool) => (
                              <li
                                key={tool.label}
                                className='flex items-center gap-3 p-4 text-sm'
                              >
                                <span className='grid size-9 shrink-0 place-items-center rounded-lg bg-muted'>
                                  <Package className='size-4' />
                                </span>
                                <span className='min-w-0 font-medium wrap-anywhere'>
                                  {tool.label}
                                </span>
                                <span className='ms-auto text-xs text-muted-foreground'>
                                  {tool.version}
                                </span>
                              </li>
                            ))}
                        </ul>
                      </section>
                    ))}
                  </>
                )}
              </div>
              <aside className='min-w-0 space-y-4'>
                <section className='min-w-0'>
                  <h3 className='sr-only'>Template details</h3>
                  <dl className='space-y-5 text-sm'>
                    {[
                      ['Version', item.version],
                      ['Category', item.categories.join(', ')],
                      [
                        'Updated',
                        item.updatedAt
                          ? new Date(item.updatedAt).toLocaleDateString(
                              'en-AU',
                              {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                              }
                            )
                          : null,
                      ],
                      ['Downloads', item.downloads?.toLocaleString('en-AU')],
                      ['Workspace files', release?.files],
                      ['Includes', release?.includes?.join(' · ')],
                    ].map(([label, value]) =>
                      value != null && value !== '' ? (
                        <div key={label} className='grid gap-1.5'>
                          <dt className='text-xs text-muted-foreground'>
                            {label}
                          </dt>
                          <dd className='capitalize tabular-nums'>{value}</dd>
                        </div>
                      ) : null
                    )}
                  </dl>
                </section>
              </aside>
            </div>
          </article>
        ) : (
          <>
            <div className='flex items-center gap-3'>
              <label className='relative min-w-0 flex-1'>
                <Search className='absolute start-3 top-2.5 size-4 text-muted-foreground' />
                <Input
                  type='search'
                  aria-label='Search templates'
                  placeholder='Search templates'
                  className='ps-9'
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </label>
              {picker}
            </div>
            <nav
              className='profile-catalog-chips mt-3'
              aria-label='Template categories'
            >
              {['All', ...groups.map((g) => g.label)].map((label) => (
                <button
                  key={label}
                  aria-pressed={category === label}
                  onClick={() => filter(label)}
                >
                  {label}
                </button>
              ))}
            </nav>
            {catalog.isError ? (
              <p role='alert'>
                Could not load templates.{' '}
                <Button variant='ghost' onClick={() => void catalog.refetch()}>
                  Try again
                </Button>
              </p>
            ) : catalog.isPending ? (
              <LoadingItems label='Loading OpenClaw templates…' />
            ) : !results.length ? (
              <p role='status'>No matching templates.</p>
            ) : (
              <div className='template-setup-catalog'>
                {results.map((g) => (
                  <section key={g.label} className='template-category'>
                    <h3>{g.label}</h3>
                    <ul className='template-catalog-list'>
                      {g.items.map((t) => (
                        <li key={t.id} className='min-w-0'>
                          <button
                            className='template-catalog-row'
                            onClick={() => open(t)}
                          >
                            <Icon item={t} />
                            <span className='template-row-body'>
                              <strong>{t.name}</strong>
                              <span className='template-byline'>
                                {t.publisher} · v{t.version}
                              </span>
                              <span className='truncate text-xs text-muted-foreground'>
                                {t.summary}
                              </span>
                            </span>
                            <ChevronRight />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    </Page>
  )
}

export function Personality({
  text,
  summary,
}: {
  text: string
  summary: string
}) {
  return (
    <DocumentPreview
      text={text}
      summary={summary}
      title='Personality'
      file='SOUL.md'
    />
  )
}
export function DocumentPreview({
  title,
  file,
  text,
  summary,
}: {
  text: string
  summary: string
  title: string
  file?: string
}) {
  const [expanded, toggle] = useState(false)
  // Render the document as text. Never load remote images or execute markup.
  const blocks = text
    .trim()
    .split(/(```[^\n]*\n[\s\S]*?```)/)
    .flatMap((part, i) => (i % 2 ? [part] : part.split(/\n\s*\n/)))
    .map((b) => b.trim())
    .filter(Boolean)
    .filter(
      (b) => !file || (!/^#\s/.test(b) && b !== summary && b !== '## Purpose')
    )
  const clipped = blocks.length > 3 || text.length > 600
  return (
    <section>
      <div className='mb-2 flex items-center gap-2 text-sm text-muted-foreground'>
        <h3 className='font-medium'>{title}</h3>
        {file && (
          <span className='rounded-md bg-muted px-2 py-1 font-mono text-xs'>
            {file}
          </span>
        )}
      </div>
      <div className='overflow-hidden rounded-2xl bg-card'>
        <div
          className={
            clipped && !expanded
              ? 'max-h-32 overflow-hidden [mask-image:linear-gradient(black_75%,transparent)]'
              : ''
          }
        >
          <div className='space-y-3 p-5 text-sm leading-relaxed wrap-anywhere'>
            {blocks.map((b, i) =>
              b.startsWith('```') ? (
                <pre
                  key={i}
                  className='overflow-x-auto rounded-xl bg-background/60 p-4 text-xs leading-relaxed'
                >
                  <code>{b.slice(b.indexOf('\n') + 1, -3).trimEnd()}</code>
                </pre>
              ) : /^#+\s/.test(b) ? (
                <h4 key={i} className='font-semibold'>
                  {b.replace(/^#+\s*/, '')}
                </h4>
              ) : b.startsWith('- ') ? (
                <ul
                  key={i}
                  className='list-disc space-y-1 ps-5 marker:text-muted-foreground'
                >
                  {b
                    .slice(2)
                    .split(/\n- /)
                    .map((line, j) => (
                      <li key={j}>{line}</li>
                    ))}
                </ul>
              ) : (
                <p key={i} className='whitespace-pre-line'>
                  {b}
                </p>
              )
            )}
          </div>
        </div>
        {clipped && (
          <button
            className='flex w-full items-center gap-2 px-5 py-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground'
            aria-expanded={expanded}
            onClick={() => toggle(!expanded)}
          >
            {expanded ? 'Show less' : 'Show more'}
            <ChevronDown
              className={expanded ? 'size-4 rotate-180' : 'size-4'}
            />
          </button>
        )}
      </div>
    </section>
  )
}
