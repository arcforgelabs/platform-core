import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { Activity as Pulse } from 'lucide-react'
import { getJson, useMe } from '@/lib/api'
import { useTeam } from '@/lib/console-api'
import { Input } from '@/components/ui/input'
import { LoadingItems } from '@/components/ui/skeleton'
import { useOrganisation } from '@/components/layout/use-organisation'
import { Page, QueryView } from '@/components/page'
import { accountFeatures } from '../settings/components/account-features'
import { SessionActivity } from './session-activity'

type Event = { by: string; target: string; action: string; at: number }
export function Activity() {
  const { person } = useSearch({ from: '/_authenticated/activity' })
  const me = useMe()
  const { requested: account } = useOrganisation()
  const accounts = me.error ? [] : (me.data?.accounts ?? [])
  const allowed = accounts.filter(
    (a) => a.role === 'owner' || a.role === 'admin'
  )
  const selected =
    account === undefined ? accounts[0] : accounts.find((a) => a.id === account)
  const sessions = accountFeatures(me.data, selected?.id)?.activity
  const audit = allowed.find((a) => a.id === selected?.id)
  if (person)
    return (
      <Page narrow title='Activity' mobileTitle='People' hideHeading>
        <Link
          className='inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground'
          to='/activity'
          search={{ account }}
        >
          &lsaquo; Activity
        </Link>
        {selected && sessions && account === selected.id ? (
          <Sessions
            key={selected.id + person}
            id={selected.id}
            viewer={me.data?.uid}
            agents={sessions.agents}
            person={person}
          />
        ) : me.isPending ? (
          <LoadingItems label='Loading activity...' />
        ) : (
          <p className='mt-6'>Member activity unavailable.</p>
        )}
      </Page>
    )
  return (
    <Page narrow title='Activity' mobileTitle='People'>
      <QueryView query={me} what='Organisations'>
        {() => (
          <div className='space-y-8'>
            {sessions && selected && (
              <Sessions
                key={'sessions-' + selected.id}
                audit={audit && <History id={audit.id} embedded />}
                id={selected.id}
                agents={sessions.agents}
                viewer={me.data?.uid}
              />
            )}
            {!sessions && audit ? (
              <History key={'audit-' + audit.id} id={audit.id} />
            ) : (
              !sessions && (
                <p role='status'>
                  Activity is available to organisation owners and admins.
                </p>
              )
            )}
          </div>
        )}
      </QueryView>
    </Page>
  )
}

function Sessions({
  id,
  agents,
  viewer,
  person,
  audit,
}: {
  audit?: React.ReactNode
  person?: string
  id: string
  agents: { id: string; name: string }[]
  viewer?: string
}) {
  const team = useTeam(id)
  const data = team.data
  if (
    team.error ||
    !data ||
    data.account?.id !== id ||
    !viewer ||
    data.me !== viewer
  )
    return (
      <>
        {team.isPending ? (
          <LoadingItems label='Loading sessions…' />
        ) : (
          <p role='status'>Session history unavailable.</p>
        )}
        {!team.isPending && audit && <History id={id} />}
      </>
    )
  if (person) {
    const member = data.members.find((m) => m.uid === person && !m.invited)
    return member ? (
      <SessionActivity
        account={id}
        viewer={viewer}
        agents={agents}
        members={[]}
        profile={{ id: person, name: member.name, role: member.role }}
      />
    ) : (
      <p className='mt-6'>Member activity unavailable.</p>
    )
  }
  return (
    <SessionActivity
      account={id}
      viewer={viewer}
      agents={agents}
      audit={audit}
      members={data.members.flatMap((m) =>
        m.uid && !m.invited ? [{ id: m.uid, name: m.name }] : []
      )}
    />
  )
}

function History({ id, embedded }: { id: string; embedded?: boolean }) {
  const [search, setSearch] = useState('')
  const query = useQuery({
    queryKey: ['account-activity', id],
    queryFn: () =>
      getJson<{ activity: Event[] }>('/api/accounts/' + id + '/activity'),
    refetchInterval: 60000,
  })
  if (query.isError)
    return (
      <section
        role='alert'
        className='flex flex-col items-center gap-3 rounded-2xl border bg-card px-6 py-10 text-center'
      >
        <Pulse className='size-6 text-muted-foreground' aria-hidden />
        <h2 className='font-semibold'>Couldn’t load activity</h2>
        <p className='text-sm text-muted-foreground'>
          Organisation changes are unavailable right now.
        </p>
        <button
          type='button'
          disabled={query.isFetching}
          className='rounded-full bg-secondary px-4 py-2 text-sm font-medium hover:bg-muted'
          onClick={() => void query.refetch()}
        >
          {query.isFetching ? 'Retrying…' : 'Try again'}
        </button>
      </section>
    )
  return (
    <QueryView query={query} what='Activity'>
      {({ activity }) => {
        const shown = activity.filter((e) =>
          [e.by, e.action, e.target]
            .join(' ')
            .toLowerCase()
            .includes(search.trim().toLowerCase())
        )
        return (
          <div className='space-y-4'>
            {!embedded && (
              <h2 className='flex flex-wrap items-center gap-2 text-base font-semibold'>
                <Pulse className='size-4' />
                Organisation changes
                <span className='text-xs text-muted-foreground'>
                  Latest {activity.length}
                </span>
              </h2>
            )}
            <Input
              type='search'
              aria-label='Search activity'
              placeholder='Search activity…'
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {shown.length === 0 ? (
              <p role='status'>
                {activity.length
                  ? 'No matching changes.'
                  : 'No changes recorded.'}
              </p>
            ) : (
              <ol className='divide-y rounded-xl bg-card'>
                {shown.map((e, i) => (
                  <li
                    key={i}
                    className='flex flex-wrap justify-between gap-2 p-4 text-sm'
                  >
                    <div className='min-w-0'>
                      <strong className='font-medium'>{e.by}</strong>
                      <p className='wrap-anywhere text-muted-foreground'>
                        {e.action.replace(/[._]/g, ' ')} · {e.target}
                      </p>
                    </div>
                    <time
                      dateTime={new Date(e.at).toISOString()}
                      className='text-xs text-muted-foreground'
                    >
                      {new Date(e.at).toLocaleString()}
                    </time>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )
      }}
    </QueryView>
  )
}
