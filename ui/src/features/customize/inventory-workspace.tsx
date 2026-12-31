import { useState } from 'react'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { ChevronRight, Search } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { LoadingItems } from '@/components/ui/skeleton'
import { Page } from '@/components/page'
import type { fetchCustomize } from './client'
import { CustomizeAgentMenu } from './local-workspace'
import { ToolIcon } from './tool-icon'
import { useInventory } from './use-inventory'

type View = NonNullable<Awaited<ReturnType<typeof fetchCustomize>>>['view']
type Plugin = NonNullable<View['plugins']>['data'][number]
type Skill = NonNullable<View['skills']>['data'][number]

function pluginState(p: Plugin) {
  if (p.status === 'failed') return 'Not working'
  if (!p.enabled || p.status === 'disabled') return 'Off'
  if (p.restartRequired) return 'Restart needed'
  return p.status === 'loaded' ? 'Running' : 'On, not confirmed running'
}
function skillState(s: Skill) {
  if (s.eligible) return 'Ready'
  const n = s.missingRequirements
  return n
    ? 'Needs ' + n + (n === 1 ? ' more requirement' : ' more requirements')
    : 'Not ready'
}
const origins = {
  workspace: "In this agent's workspace",
  shared: 'Shared on this computer',
  bundled: 'Built in',
  other: 'Added from another source',
}

// Reports only. Changes need the permission proof in #2385.
export function InventoryWorkspace() {
  const { agent, section, choices, residents, page, aged, loading, error } =
    useInventory()
  const skills = section === 'skills'
  return (
    <Page title={skills ? 'Skills' : 'Plugins'} plainHeader>
      {page && agent ? (
        <Inventory
          key={JSON.stringify([page.view.target, page.grantRevision, skills])}
          view={page.view}
          skills={skills}
          aged={aged}
          name={agent.label}
          residents={residents.map((a) => a.label)}
        />
      ) : (
        <div className='grid gap-4'>
          <CustomizeAgentMenu />
          {loading ? (
            <LoadingItems
              layout='tools'
              count={8}
              label='Loading plugins and skills…'
            />
          ) : (
            <p role='status'>
              {error || agent
                ? "This agent's plugins and skills are unavailable right now."
                : choices.length
                  ? 'That agent is unavailable. Choose another agent.'
                  : 'No agents available to customize.'}
            </p>
          )}
        </div>
      )}
    </Page>
  )
}

function Inventory({
  view,
  skills,
  aged,
  name,
  residents,
}: {
  view: View
  skills: boolean
  aged: boolean
  name: string
  residents: string[]
}) {
  const { hash } = useLocation()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const kind = skills ? 'skill' : 'plugin'
  const report = skills ? view.skills : view.plugins
  const stale = !!report && (report.stale || aged)
  const items = skills
    ? view.skills?.data.map((s) => ({
        id: s.id,
        origin: origins[s.origin],
        state: skillState(s),
        facts: [
          ['Available to ' + name, s.eligible ? 'Yes' : 'No'],
          ['Missing requirements', String(s.missingRequirements)],
        ],
      }))
    : view.plugins?.data.map((p) => ({
        id: p.id,
        origin: p.bundled ? 'Built in' : 'Added to this computer',
        state: pluginState(p),
        facts: [
          ['Enabled', p.enabled ? 'Yes' : 'No'],
          [
            'Restart required',
            p.restartRequired == null
              ? 'Unknown'
              : p.restartRequired
                ? 'Yes'
                : 'No',
          ],
        ],
      }))
  const selected = items?.find(
    (i) =>
      hash === kind + '-' + i.id ||
      hash === kind + '-' + encodeURIComponent(i.id)
  )
  const term = query.trim().toLowerCase()
  const rows = items?.filter((i) => i.id.toLowerCase().includes(term)) ?? []
  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-center gap-3'>
        <label className='relative min-w-0 flex-1 basis-56'>
          <Search className='absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground' />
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
        <CustomizeAgentMenu />
      </div>
      {!skills && !!residents.length && (
        <p className='text-xs text-muted-foreground'>
          Shared with {residents.join(', ')}
        </p>
      )}
      {selected && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open)
              void navigate({
                to: '/customize',
                search: true,
                hash: '',
                replace: true,
              })
          }}
        >
          <DialogContent className='sm:max-w-sm'>
            <div className='flex items-center gap-3 pe-6'>
              <ToolIcon id={selected.id} label={selected.id} large />
              <div className='min-w-0'>
                <DialogTitle className='wrap-anywhere'>
                  {selected.id}
                </DialogTitle>
                <DialogDescription className='mt-1'>
                  {skills ? 'Skill' : 'Plugin'} · {selected.origin}
                </DialogDescription>
              </div>
            </div>
            {stale && (
              <p role='status' className='text-sm text-muted-foreground'>
                Out of date
              </p>
            )}
            <dl className='divide-y text-sm'>
              {[['Status', selected.state], ...selected.facts].map(
                ([label, value]) => (
                  <div
                    key={label}
                    className='flex justify-between gap-4 py-3 wrap-anywhere'
                  >
                    <dt className='text-muted-foreground'>{label}</dt>
                    <dd className='text-end font-medium'>{value}</dd>
                  </div>
                )
              )}
            </dl>
          </DialogContent>
        </Dialog>
      )}
      {stale && report && (
        <p role='status' className='text-sm text-muted-foreground'>
          <strong className='font-medium text-foreground'>Out of date</strong> ·
          Last reported{' '}
          <time dateTime={new Date(report.observedAt).toISOString()}>
            {new Date(report.observedAt).toLocaleString('en-AU', {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </time>
        </p>
      )}
      {!report ? (
        <p role='status' className='rounded-2xl bg-card p-5 text-sm'>
          {skills ? 'Skill' : 'Plugin'} list unavailable. There is no current
          report from this computer, so we can't tell what is installed.
        </p>
      ) : !items?.length ? (
        <p className='rounded-2xl bg-card p-5 text-sm'>
          {stale
            ? 'No ' + kind + 's in the last report.'
            : skills
              ? 'No skills available to ' + name + '.'
              : 'No plugins installed.'}
        </p>
      ) : (
        <section>
          <h2 className='mb-3 text-base font-semibold'>
            {skills ? 'Skills' : 'Installed'}{' '}
            <span className='ms-1 text-xs font-normal text-muted-foreground'>
              {items.length}
            </span>
          </h2>
          {rows.length ? (
            <ul className='grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-2'>
              {rows.map((i) => (
                <li
                  key={i.id}
                  id={kind + '-' + i.id}
                  className='min-w-0 scroll-mt-20'
                >
                  <Link
                    to='/customize'
                    search={true}
                    hash={kind + '-' + i.id}
                    aria-haspopup='dialog'
                    className='group flex h-full items-center gap-3 rounded-2xl bg-card p-4 transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring'
                  >
                    <span className='grid size-10 shrink-0 place-items-center rounded-xl bg-background/60'>
                      <ToolIcon id={i.id} label={i.id} large />
                    </span>
                    <span className='min-w-0 flex-1 text-sm'>
                      <span className='block font-medium wrap-anywhere'>
                        {i.id}
                      </span>
                      <span className='mt-1 block text-xs leading-5 text-muted-foreground'>
                        {i.origin} · {i.state}
                      </span>
                    </span>
                    <ChevronRight className='size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5' />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className='py-8 text-center text-sm text-muted-foreground'>
              No matching {kind}s
            </p>
          )}
        </section>
      )}
    </div>
  )
}
