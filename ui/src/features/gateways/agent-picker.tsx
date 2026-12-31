import { useEffect, useState, useRef, useLayoutEffect } from 'react'
import { ArrowUpRight, Copy, Bot } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingValue } from '@/components/ui/skeleton'
import type { Picker } from './context'

type Agent = Picker['agents'][number]
function identity(a: Agent) {
  return JSON.stringify([
    a.computerId,
    a.gatewayId,
    a.generation,
    a.agentId,
    a.upstreamAgentId,
  ])
}
function remembered(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function remember(key: string, value: string | null) {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    /* Storage is optional. */
  }
}
export function AgentPicker({ data }: { data: Picker }) {
  const storage = JSON.stringify(['recent-agent', data.accountId, data.actorId])
  const revision = JSON.stringify([
    storage,
    data.grantRevision,
    data.agents.map((a) => [identity(a), a.canOpen]),
  ])
  return <Selection key={revision} storage={storage} data={data} />
}
function Selection({ storage, data }: { storage: string; data: Picker }) {
  const { agents, resolve, create } = data
  const [selection, setSelection] = useState(() => remembered(storage))
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  const current = agents.find((a) => identity(a) === selection && a.canOpen)
  const agent = current ?? (agents.length === 1 ? agents[0] : undefined)
  useEffect(() => {
    if (!current) remember(storage, null)
  }, [current, storage])
  useLayoutEffect(() => () => request.current?.abort(), [])
  async function resolveLink(copy: boolean) {
    if (!agent?.canOpen || busy) return
    const { computerId, gatewayId, generation, agentId, upstreamAgentId } =
      agent
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setNotice('')
    const link = async () => {
      const url = new URL(
        await resolve(
          {
            scope: 'agent',
            computerId,
            gatewayId,
            generation,
            agentId,
            upstreamAgentId,
          },
          controller.signal
        )
      )
      if (controller.signal.aborted) throw new Error()
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.pathname !== '/new' ||
        url.search !==
          '?' + new URLSearchParams({ agent: upstreamAgentId }).toString() ||
        url.hash
      )
        throw new Error()
      return url.href
    }
    try {
      if (copy) {
        if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write)
          await navigator.clipboard.writeText(await link())
        else {
          const content = link().then(
            (href) => new Blob([href], { type: 'text/plain' })
          )
          // Permission denial can prevent the browser from ever consuming
          // the ClipboardItem. Observe both promises from the same gesture.
          const write = Promise.resolve().then(() =>
            navigator.clipboard.write([
              new ClipboardItem({ 'text/plain': content }),
            ])
          )
          await Promise.all([content, write])
        }
        setNotice('Link copied')
      } else window.location.assign(await link())
      if (!controller.signal.aborted) remember(storage, identity(agent))
    } catch {
      if (controller.signal.aborted) return
      remember(storage, null)
      setNotice('Couldn’t get this link. Refresh your agents and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className='flex min-h-[300px] flex-col justify-between gap-4 rounded-md border bg-card p-5'>
      <div className='flex items-center justify-between'>
        <h2 className='text-xl font-medium'>Your agents</h2>
        <Bot className='size-7 text-primary' />
      </div>
      {agents.length ? (
        <>
          <label className='grid gap-2 text-sm'>
            Choose an agent
            <select
              className='h-10 w-full rounded-md border bg-background px-3'
              disabled={busy}
              value={agent ? identity(agent) : ''}
              onChange={(e) => {
                setSelection(e.target.value)
                setNotice('')
                remember(storage, e.target.value)
              }}
            >
              <option value=''>Select an agent</option>
              {agents.map((a) => (
                <option
                  key={identity(a)}
                  value={identity(a)}
                  disabled={!a.canOpen}
                >
                  {a.label} · {a.upstreamAgentId} · {a.computerId}
                </option>
              ))}
            </select>
          </label>
          <div className='flex flex-wrap items-center gap-3'>
            <Button
              disabled={!agent?.canOpen || busy}
              onClick={() => void resolveLink(false)}
            >
              Open <ArrowUpRight />
            </Button>
            <Button
              variant='outline'
              disabled={!agent?.canOpen || busy}
              onClick={() => void resolveLink(true)}
            >
              <Copy /> Copy link
            </Button>
          </div>
        </>
      ) : (
        <p role='status' className='text-muted-foreground'>
          {data.denied ? (
            'No agents are available to you.'
          ) : data.unavailable ? (
            'Agent list unavailable. Retrying…'
          ) : !data.grantRevision ? (
            <LoadingValue label='Loading agents' />
          ) : (
            'No agents are available to you.'
          )}
        </p>
      )}
      {notice && <p role='status'>{notice}</p>}
      {create && (
        <div className='border-t pt-3'>
          <Button variant='link' onClick={create}>
            Create agent
          </Button>
        </div>
      )}
    </section>
  )
}
