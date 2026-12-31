import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { getJson, useMe } from '@/lib/api'
import { useTeam } from '@/lib/console-api'
import { initials } from '@/lib/format'
import { accountFeatures } from '../settings/components/account-features'
import type { SessionPage } from './session-activity'

export function ActivityRoster({
  account,
  onSelect,
  filtering,
}: {
  filtering: boolean
  account: string
  onSelect: () => void
}) {
  const [name, setName] = useState('')
  const [onlyOnline, setOnlyOnline] = useState(false)
  const me = useMe()
  const viewer = me.data?.uid
  const team = useTeam(account)
  const enabled =
    !!viewer &&
    !me.error &&
    !!accountFeatures(me.data, account)?.activity &&
    !team.error &&
    team.data?.account?.id === account &&
    team.data.me === viewer
  const current = useQuery({
    queryKey: ['activity-roster', viewer, account],
    enabled,
    queryFn: () => {
      const until = Date.now() + 1
      return getJson<SessionPage>(
        '/api/accounts/' +
          account +
          '/session-activity?current=1&from=' +
          (until - 86400000 * 7) +
          '&until=' +
          until
      )
    },
    select: (page) => page.online?.map((m) => m.uid) ?? page.present,
    refetchInterval: 60000,
    retry: false,
    gcTime: 0,
  })
  if (!enabled || !team.data) return null
  const active = new Set(current.error ? [] : current.data)
  const people = team.data.members
    .flatMap((m) =>
      m.uid && !m.invited
        ? [{ id: m.uid, name: m.name, online: active.has(m.uid) }]
        : []
    )
    .filter(
      (m) =>
        (!onlyOnline || m.online) &&
        m.name.toLowerCase().includes(name.trim().toLowerCase())
    )
    .sort(
      (a, b) =>
        Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)
    )
  if (!people.length && !filtering) return null
  return (
    <section aria-label='Member activity' className='mt-3 space-y-1'>
      {filtering && (
        <div className='mb-3 grid gap-2'>
          <input
            type='search'
            aria-label='Filter members by name'
            placeholder='Find a member...'
            className='h-9 w-full rounded-lg border bg-background px-3 text-sm'
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <label className='flex items-center gap-2 px-2 text-sm'>
            <input
              type='checkbox'
              className='accent-primary'
              checked={onlyOnline}
              onChange={(e) => setOnlyOnline(e.target.checked)}
            />
            Active only
          </label>
        </div>
      )}
      {!people.length && (
        <p role='status' className='px-2 text-sm text-muted-foreground'>
          No matching members
        </p>
      )}
      {[true, false].map(
        (online) =>
          people.some((m) => m.online === online) && (
            <div key={String(online)} className='mb-3'>
              <h3 className='px-2 py-1 text-xs font-medium tracking-wide text-muted-foreground uppercase'>
                {online ? 'Active' : current.data?.length ? 'Other' : 'Members'}
              </h3>
              {people
                .filter((m) => m.online === online)
                .map((m) => (
                  <Link
                    key={m.id}
                    to='/activity'
                    search={{ account, person: m.id }}
                    onClick={onSelect}
                    className='flex h-10 items-center gap-2 rounded-md px-2 text-sm hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium'
                  >
                    <span
                      aria-hidden
                      className='relative grid size-6 shrink-0 place-items-center rounded-full bg-linear-to-br from-cyan-700 to-slate-800 text-[10px] font-medium text-white'
                    >
                      {initials(m.name)}
                      {m.online && (
                        <span className='absolute -right-0.5 bottom-0 size-2 rounded-full bg-ok ring-2 ring-sidebar' />
                      )}
                    </span>
                    <span className='truncate'>{m.name}</span>
                    {m.online && <span className='sr-only'>Active</span>}
                  </Link>
                ))}
            </div>
          )
      )}{' '}
    </section>
  )
}
