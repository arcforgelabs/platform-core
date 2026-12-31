import { useContext, useEffect, useState, type ReactNode } from 'react'
import { RotateCw } from 'lucide-react'
import { useMe } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { LoadingItems } from '@/components/ui/skeleton'
import { ArcForgeWordmark } from '@/components/arc-forge-wordmark'
import { InboxContext, type Targets } from '@/components/layout/pilot-context'
import { Page } from '@/components/page'
import { Claws } from '@/features/claws'
import { CustomizePage } from '@/features/customize'
import { fetchCustomize } from '@/features/customize/client'
import { AgentPicker } from './agent-picker'
import { GatewayContext, type Picker } from './context'
import { Systems } from './systems'

type Snapshot = Omit<Picker, 'create' | 'resolve'> & {
  expiresAt: number
  targets?: Targets
  customize: boolean
}
const options = {
  cache: 'no-store',
  redirect: 'error',
  credentials: 'same-origin',
} as const

export function PilotShell({ children }: { children: ReactNode }) {
  const query = useMe()
  const me = query.data
  if (!me && !query.isFetched) return <LoadingItems label='Loading Account' />
  if (!me || query.error)
    return (
      <main className='flex min-h-svh flex-1 items-center justify-center p-5'>
        <div className='flex w-full max-w-md flex-col items-center rounded-xl border bg-card px-6 py-10 text-center text-card-foreground shadow-sm sm:px-10'>
          <ArcForgeWordmark className='mb-7 h-8' />
          <div role='alert'>
            <h1 className='text-2xl font-semibold tracking-tight text-balance'>
              We couldn’t load your account
            </h1>
            <p className='mt-3 text-base text-pretty text-muted-foreground'>
              If this keeps happening, wait a few minutes before trying again.
            </p>
          </div>
          <Button
            className='mt-6 min-h-11 min-w-36'
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RotateCw aria-hidden />
            <span aria-live='polite'>
              {query.isFetching ? 'Trying again…' : 'Try again'}
            </span>
          </Button>
        </div>
      </main>
    )
  if (!me.pilotAccount) return children
  if (
    !me.uid ||
    me.accounts?.length !== 1 ||
    me.accounts[0].id !== me.pilotAccount
  )
    return null
  return (
    <Session
      key={JSON.stringify([me.uid, me.pilotAccount])}
      accountId={me.pilotAccount}
      actorId={me.uid}
    >
      {children}
    </Session>
  )
}

function Session({
  accountId,
  actorId,
  children,
}: {
  accountId: string
  actorId: string
  children: ReactNode
}) {
  const [denied, deny] = useState(false)
  const [failed, fail] = useState(false)
  const [snapshot, set] = useState<Snapshot | null>(null)
  const path = '/api/accounts/' + encodeURIComponent(accountId) + '/agents'
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    let expiry: number
    async function refresh() {
      const response = await fetch(path, {
        ...options,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if ([401, 403, 404].includes(response.status)) {
        window.clearTimeout(expiry)
        set(null)
        fail(false)
        deny(true)
        return
      }
      if (!response.ok) {
        if (response.status < 500 && response.status !== 429) set(null)
        throw Error()
      }
      const next: Snapshot = await response.json()
      const remaining = next.expiresAt - Date.now()
      if (
        controller.signal.aborted ||
        next.accountId !== accountId ||
        next.actorId !== actorId ||
        !next.grantRevision ||
        !Number.isSafeInteger(next.expiresAt) ||
        remaining <= 0
      ) {
        if (!controller.signal.aborted) set(null)
        throw Error()
      }
      window.clearTimeout(expiry)
      fail(false)
      set(next)
      expiry = window.setTimeout(
        () => set(null),
        Math.min(remaining, 2147483647)
      )
      timer = window.setTimeout(
        load,
        Math.min(60000, Math.max(1000, remaining * 0.8))
      )
    }
    function load() {
      void refresh().catch(() => {
        if (controller.signal.aborted) return
        fail(true)
        timer = window.setTimeout(load, 15000)
      })
    }
    load()
    return () => {
      controller.abort()
      window.clearTimeout(expiry)
      window.clearTimeout(timer)
    }
  }, [accountId, actorId, path])
  const live = snapshot
  const value: Picker = {
    accountId,
    actorId,
    agents: live?.agents ?? [],
    grantRevision: live?.grantRevision ?? '',
    create: null,
    customize: live?.customize,
    machines: live?.machines,
    denied,
    unavailable: failed,
    inboxPlanned: !!live && !live.targets,
    async resolve(target, signal) {
      if (!live || live.expiresAt <= Date.now()) throw Error()
      const result = await fetch(path + '/resolve', {
        ...options,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target,
          actorId,
          grantRevision: live.grantRevision,
        }),
        signal,
      })
      if (!result.ok || signal.aborted || live.expiresAt <= Date.now())
        throw Error()
      const { href } = await result.json()
      if (live.expiresAt <= Date.now()) throw Error()
      return href
    },
  }
  return (
    <InboxContext.Provider
      value={
        live?.targets
          ? {
              accountId,
              recipient: actorId,
              grantRevision: live.grantRevision,
              expiresAt: live.expiresAt,
              targets: live.targets,
            }
          : null
      }
    >
      <GatewayContext.Provider value={value}>
        {children}
      </GatewayContext.Provider>
    </InboxContext.Provider>
  )
}

export function AgentsPage() {
  const data = useContext(GatewayContext)
  if (!data) return <Claws />
  return (
    <Page title='Agents'>
      <AgentPicker data={data} />
      {data.agents.some((a) => a.canOpen) && data.customize && (
        <Customize
          key={JSON.stringify([
            data.accountId,
            data.actorId,
            data.grantRevision,
            data.agents,
          ])}
          data={data}
        />
      )}
      {data.machines && (
        <div className='mt-6'>
          <Systems rows={data.machines} open={null} />
        </div>
      )}
    </Page>
  )
}

export function Customize({ data }: { data: Picker }) {
  const [selected, select] = useState('')
  const agent = data.agents.find((a, i) => String(i) === selected && a.canOpen)
  const picker = (
    <label>
      Customize an agent{' '}
      <select value={selected} onChange={(e) => select(e.target.value)}>
        <option value=''>Choose an agent</option>
        {data.agents.map(
          (a, i) =>
            a.canOpen && (
              <option key={i} value={i}>
                {a.label} · {a.upstreamAgentId} · {a.computerId}
              </option>
            )
        )}
      </select>
    </label>
  )
  return (
    <div className='mt-5'>
      {picker}
      {agent && <Details key={selected} data={data} agent={agent} />}
    </div>
  )
}

function Details({
  data,
  agent,
}: {
  data: Picker
  agent: Picker['agents'][number]
}) {
  const [unavailable, fail] = useState(false)
  const [page, set] = useState<Awaited<ReturnType<typeof fetchCustomize>>>(null)
  const { actorId, accountId, grantRevision } = data
  const { computerId, gatewayId, generation, agentId, upstreamAgentId } = agent
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    void fetchCustomize(
      {
        accountId,
        actorId,
        grantRevision,
        target: {
          scope: 'agent',
          computerId,
          gatewayId,
          generation,
          agentId,
          upstreamAgentId,
        },
      },
      controller.signal
    )
      .then((result) => {
        if (
          controller.signal.aborted ||
          !result ||
          result.expiresAt <= Date.now()
        ) {
          if (!controller.signal.aborted) fail(true)
          return
        }
        set(result)
        timer = window.setTimeout(
          () => {
            controller.abort()
            set(null)
            fail(true)
          },
          Math.min(result.expiresAt - Date.now(), 2147483647)
        )
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true)
      })
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [
    accountId,
    actorId,
    grantRevision,
    computerId,
    gatewayId,
    generation,
    agentId,
    upstreamAgentId,
  ])
  if (unavailable)
    return (
      <p role='alert'>
        Agent settings are unavailable. Choose the agent again to retry.
      </p>
    )
  return page ? (
    <CustomizePage
      {...page}
      agentLabel={agent.label}
      computerLabel={computerId}
      picker={null}
    />
  ) : null
}
