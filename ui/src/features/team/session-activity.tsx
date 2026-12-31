import { useState, useEffect } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ApiError, getJson } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { SelectGroup, SelectLabel, SelectItem } from '@/components/ui/select'
import { LoadingItems } from '@/components/ui/skeleton'
import { ActivitySelect } from './activity-select'
import { MemberFeed } from './member-activity'

type Choice = { id: string; name: string }
export type SessionPage = {
  partial?: boolean
  online?: { uid: string; since: number }[]
  sessions: {
    title?: string
    preview?: string
    sessionId: string
    lastActivity: number
    agentId: string
    actor: 'member' | 'unknown' | 'automation'
    memberId: string | null
    status: string
  }[]
  counts: Record<string, number>
  total: number
  present: string[]
  observedAt: number
  nextCursor: string | null
}
const day = 86400000

// The People owner passes only verified choices from the selected account.
// Do not substitute box names for inventory agent IDs.
type ActivityProps = {
  audit?: React.ReactNode
  account: string
  viewer: string
  members: Choice[]
  profile?: { id: string; name: string; role: string }
  agents: Choice[]
}
export function SessionActivity(props: ActivityProps) {
  return (
    <History
      key={JSON.stringify([props.account, props.viewer, props.profile?.id])}
      {...props}
    />
  )
}
function History({
  account,
  viewer,
  members,
  agents,
  profile,
  audit,
}: ActivityProps) {
  const navigate = useNavigate()
  const [person, choosePerson] = useState(profile ? 'member:' + profile.id : '')
  const [agent, chooseAgent] = useState('')
  const [days, range] = useState(profile ? 30 : 7)
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState('')
  const current = mode === 'current'
  const [until, refresh] = useState(() => Date.now() + 1)
  useEffect(() => {
    const timer = window.setInterval(() => refresh(Date.now() + 1), 60000)
    return () => window.clearInterval(timer)
  }, [])
  const start = Math.floor((until - 1) / day) * day - (days - 1) * day
  const params = new URLSearchParams({
    from: String(start),
    until: String(until),
    current: current ? '1' : '0',
  })
  if (person.startsWith('member:')) params.set('person', person.slice(7))
  else if (person) params.set('actor', person)
  if (agent) params.set('agent', agent)
  const path =
    '/api/accounts/' + account + '/session-activity?' + params.toString()
  const query = useInfiniteQuery({
    queryKey: ['people-sessions', viewer, path],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      getJson<SessionPage>(
        path + (pageParam ? '&cursor=' + encodeURIComponent(pageParam) : '')
      ),
    getNextPageParam: (p) => p.nextCursor,
    retry: false,
    gcTime: 0,
  })
  if (query.error) {
    const unavailable =
      query.error instanceof ApiError && [403, 404].includes(query.error.status)
    return (
      <>
        {unavailable ? (
          <p role='status'>Session history unavailable.</p>
        ) : (
          <Button onClick={() => refresh(Date.now() + 1)}>
            Reload activity
          </Button>
        )}
        {audit && (
          <section>
            <h2 className='mb-4 font-semibold'>Organisation changes</h2>
            {audit}
          </section>
        )}
      </>
    )
  }
  if (!query.data) return <LoadingItems label='Loading activity…' />
  const first = query.data.pages[0]
  const rows = query.data.pages.flatMap((p) => p.sessions)

  return (
    <MemberFeed
      profile={profile}
      account={account}
      members={members}
      data={first}
      rows={rows}
      agents={agents}
      days={days}
      setDays={range}
      search={search}
      setSearch={setSearch}
      start={start}
      more={query.hasNextPage}
      loading={query.isFetching}
      next={() => void query.fetchNextPage()}
      changes={mode === 'audit' ? audit : null}
      filter={
        <ActivitySelect
          label='Sessions'
          value={agent ? 'agent:' + agent : person || mode || 'all'}
          onChange={(value) => {
            if (value.startsWith('member:')) {
              void navigate({
                to: '/activity',
                search: { account, person: value.slice(7) },
              })
              return
            }
            chooseAgent(value.startsWith('agent:') ? value.slice(6) : '')
            choosePerson(
              value === 'automation' || value === 'unknown' ? value : ''
            )
            setMode(value === 'current' || value === 'audit' ? value : '')
            setSearch('')
          }}
        >
          <SelectItem value='all'>All sessions</SelectItem>
          <SelectItem value='current'>Current work</SelectItem>
          <SelectItem value='automation'>Automation</SelectItem>
          <SelectItem value='unknown'>Unknown actor</SelectItem>
          {audit && <SelectItem value='audit'>Organisation changes</SelectItem>}
          <SelectGroup>
            <SelectLabel>People</SelectLabel>
            {members.map((m) => (
              <SelectItem key={m.id} value={'member:' + m.id}>
                {m.name}
              </SelectItem>
            ))}
          </SelectGroup>
          <SelectGroup>
            <SelectLabel>Agents</SelectLabel>
            {agents.map((a) => (
              <SelectItem key={a.id} value={'agent:' + a.id}>
                {a.name}
              </SelectItem>
            ))}
          </SelectGroup>
        </ActivitySelect>
      }
    />
  )
}
