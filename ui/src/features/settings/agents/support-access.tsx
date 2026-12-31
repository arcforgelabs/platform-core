import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { KeyRound, Server, LockKeyhole, Clock3 } from 'lucide-react'
import { demo, getJson, sendJson, useMe, useClaws } from '@/lib/api'
import { type ClawBackups, useBackups } from '@/lib/console-api'
import { diagnosticsTarget } from '@/lib/diagnostics-target'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingItems } from '@/components/ui/skeleton'
import { AgentAvatar } from '@/components/agent-avatar'
import { ReefRpc } from '@/components/reef-rpc'

// Support access (lane #1534): a box Owner or Admin lets Arc Forge support
// use SSH on one agent for a set time, and ends it. The Worker saves the
// grant in Keycloak and queues the short support job
// (worker/routes/support.ts); the box host refuses support after the end
// with no job. It left the agent card menu on 25 Nov 2026 (#1829) and lives
// here, with the other agent settings.

type Support = {
  grant: { until: string | null; reason: string; granted_by: string } | null
  job: { state: string } | null
  events: { actor_uid: string; action: string; at: number }[]
}

const HOUR = 60 * 60 * 1000
// The Worker refuses an end more than 7 days away. The longest choice ends
// 10 minutes before that, so a delay or a fast clock never makes it too long.
const LENGTHS = [
  { label: '4 hours', ms: 4 * HOUR },
  { label: '1 day', ms: 24 * HOUR },
  { label: '3 days', ms: 72 * HOUR },
  { label: '7 days', ms: 168 * HOUR - 10 * 60_000 },
] as const

const path = (box: string) =>
  '/api/claws/' + encodeURIComponent(box) + '/support'

function useSupport(box: string, often: boolean) {
  return useQuery({
    queryKey: ['support', box],
    queryFn: () =>
      demo
        ? Promise.resolve<Support>({ grant: null, job: null, events: [] })
        : getJson<Support>(path(box)),
    // While the dialog is open, or a job waits, look again every 5 seconds.
    // While a grant is open, look every minute, so the row turns Closed
    // soon after the end.
    refetchInterval: (q) =>
      demo
        ? false
        : often || pending(q.state.data?.job)
          ? 5000
          : openUntil(q.state.data)
            ? 60_000
            : false,
  })
}

const pending = (job: Support['job'] | undefined) =>
  job?.state === 'queued' || job?.state === 'running'

// An open grant is one with an end still to come. The host is not asked:
// a saved grant is not proof that SSH works.
function openUntil(s: Support | undefined): Date | null {
  const until = s?.grant?.until
  if (!until) return null
  const end = new Date(until)
  return end.getTime() > Date.now() ? end : null
}

const fmt = (d: Date) =>
  d.toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })

const ACTIONS: Record<string, string> = {
  'support.grant': 'Allowed',
  'support.end': 'Ended',
}

function State({ data }: { data: Support | undefined }) {
  if (!data) return <span className='text-sm text-muted-foreground'>—</span>
  const end = openUntil(data)
  return (
    <span className='flex flex-wrap items-center gap-2 text-sm'>
      {end ? (
        <Badge>Open until {fmt(end)}</Badge>
      ) : (
        <Badge variant='outline'>Closed</Badge>
      )}
      {pending(data?.job) && (
        <span className='text-muted-foreground'>Change waits for the box</span>
      )}
      {data?.job?.state === 'failed' && (
        <span className='text-destructive'>Last change failed</span>
      )}
    </span>
  )
}

function SupportDialog({
  box,
  open,
  onOpenChange,
}: {
  box: ClawBackups
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const query = useSupport(box.claw, open)
  const [length, setLength] = useState<number>(LENGTHS[1].ms)
  const [reason, setReason] = useState('')
  const change = useMutation({
    mutationFn: async (end: boolean) => {
      if (demo)
        throw new Error('The demo changes no access. Use a connected agent.')
      return sendJson(
        end ? 'DELETE' : 'PUT',
        path(box.claw),
        end
          ? undefined
          : {
              until: new Date(Date.now() + length).toISOString(),
              reason: reason.trim(),
            }
      )
    },
    onSuccess: () => setReason(''),
    onSettled: () => query.refetch(),
  })
  const end = openUntil(query.data)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-h-[90dvh] overflow-y-auto'>
        <DialogHeader>
          <DialogTitle className='pe-6'>
            Support access — {box.label}
          </DialogTitle>
          <DialogDescription>
            Let Arc Forge support use SSH on this agent for a set time. This
            does not open the agent's app. You can end it at any time.
          </DialogDescription>
        </DialogHeader>
        {query.isPending ? (
          <LoadingItems label='Loading…' />
        ) : query.isError ? (
          <p role='alert' className='text-sm'>
            Cannot read support access. No state is confirmed. Try again.
          </p>
        ) : (
          <div className='grid gap-4'>
            <State data={query.data} />
            <form
              className='grid gap-3'
              onSubmit={(e) => {
                e.preventDefault()
                change.mutate(false)
              }}
            >
              <fieldset className='grid gap-2'>
                <legend className='mb-1 text-sm font-medium'>
                  {end ? 'Change the end to' : 'Allow for'}
                </legend>
                <div className='flex flex-wrap gap-2'>
                  {LENGTHS.map((l) => (
                    <Button
                      key={l.label}
                      type='button'
                      size='sm'
                      variant={length === l.ms ? 'default' : 'outline'}
                      aria-pressed={length === l.ms}
                      onClick={() => setLength(l.ms)}
                    >
                      {l.label}
                    </Button>
                  ))}
                </div>
              </fieldset>
              <Label htmlFor={'support-reason-' + box.claw}>
                Reason (no private details)
              </Label>
              <Input
                id={'support-reason-' + box.claw}
                required
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <Button disabled={change.isPending || !reason.trim()}>
                Allow support
              </Button>
            </form>
            {end && (
              <Button
                variant='destructive'
                disabled={change.isPending}
                onClick={() => change.mutate(true)}
              >
                End support access now
              </Button>
            )}
            <p className='text-sm text-muted-foreground'>
              A change takes effect when the box job runs, in about a minute.
              After the end, the box refuses new support connections with no
              job. A session that is open can continue: contact support if it
              must stop.
            </p>
            {change.isSuccess && (
              <p role='status' className='text-sm'>
                Saved. The box job is queued.
              </p>
            )}
            {change.isError && (
              <p role='alert' className='text-sm text-destructive'>
                {change.error.message}
              </p>
            )}
            <div className='grid gap-2'>
              <h3 className='text-sm font-medium'>Last 10 changes</h3>
              {query.data.events.length === 0 ? (
                <p className='text-sm text-muted-foreground'>—</p>
              ) : (
                <ul className='grid gap-1 text-sm'>
                  {query.data.events.map((e, i) => (
                    <li key={i} className='flex justify-between gap-3'>
                      <span>{ACTIONS[e.action] ?? e.action}</span>
                      <span className='text-muted-foreground'>
                        {fmt(new Date(e.at))} · {e.actor_uid.slice(0, 8)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function AgentSupport({ box }: { box: ClawBackups }) {
  const [open, setOpen] = useState(false)
  const { data, isError, refetch } = useSupport(box.claw, false)
  const end = openUntil(data)
  return (
    <div className='flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3'>
      <div className='grid min-w-0 gap-1'>
        <p className='truncate text-sm text-strong'>{box.label}</p>
        {isError ? (
          <span role='alert' className='text-xs text-muted-foreground'>
            Couldn’t check access
          </span>
        ) : (
          <State data={data} />
        )}
      </div>
      {isError ? (
        <Button variant='outline' size='sm' onClick={() => void refetch()}>
          Retry
        </Button>
      ) : (
        <Button
          disabled={!data}
          variant='outline'
          size='sm'
          aria-label={
            (end ? 'Change or end' : 'Allow') +
            ' support access for ' +
            box.label
          }
          onClick={() => setOpen(true)}
        >
          {end ? 'Change or end' : 'Allow'}
        </Button>
      )}
      <SupportDialog box={box} open={open} onOpenChange={setOpen} />
      {box.claw === diagnosticsTarget && <ReefRpc />}
    </div>
  )
}

function AccessHeader({ local = false }: { local?: boolean }) {
  const Icon = local ? LockKeyhole : Clock3
  return (
    <div className='relative isolate overflow-hidden p-5'>
      <div
        aria-hidden
        className='absolute inset-0 -z-10 bg-[radial-gradient(circle_at_top_right,var(--accent-subtle),transparent_65%)]'
      />
      <div
        aria-hidden
        className='absolute inset-0 -z-10 [background-image:radial-gradient(var(--primary)_1px,transparent_1px)] [mask-image:linear-gradient(to_left,black,transparent_45%)] [background-size:12px_12px] opacity-30'
      />
      <div className='flex flex-wrap items-center gap-3'>
        <span className='grid size-10 place-items-center rounded-xl bg-primary/10 text-primary'>
          <KeyRound className='size-5' aria-hidden />
        </span>
        <h2 className='font-semibold text-strong'>Support access</h2>
        <span className='inline-flex items-center gap-1.5 rounded-full border bg-background px-3 py-1 text-xs'>
          <Icon className='size-3.5' aria-hidden />
          {local ? 'Local only' : 'Up to 7 days'}
        </span>
      </div>
      <p className='mt-3 text-sm text-muted-foreground'>
        {local
          ? 'Remote SSH access is disabled on these local machines.'
          : 'Give Arc Forge support temporary SSH access to an agent. You can end access at any time.'}
      </p>
    </div>
  )
}

function StagingAccess() {
  const agents = useClaws()
  const machines = new Map<string, NonNullable<typeof agents.data>>()
  for (const agent of agents.data ?? []) {
    const id = agent.computerId ?? agent.name
    machines.set(id, [...(machines.get(id) ?? []), agent])
  }
  return (
    <>
      <AccessHeader local />
      <div className='divide-y border-t px-5 text-sm'>
        {agents.isPending ? (
          <LoadingItems label='Loading machines…' />
        ) : agents.isError ? (
          <div role='alert' className='flex items-center justify-between py-3'>
            Couldn’t load machines.
            <Button
              size='sm'
              variant='outline'
              onClick={() => void agents.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : !machines.size ? (
          <p className='py-4'>No machines in this organisation.</p>
        ) : (
          Array.from(machines, ([id, group]) => (
            <div
              key={id}
              className='flex flex-wrap items-center justify-between gap-3 py-4'
            >
              <span className='inline-flex items-center gap-2 font-medium'>
                <Server className='size-4 text-muted-foreground' aria-hidden />
                {id}
              </span>
              <div className='flex flex-wrap gap-2'>
                {group.map((agent) => (
                  <span
                    key={agent.name}
                    className='inline-flex min-w-0 items-center gap-2 rounded-full bg-background py-1 pr-3 pl-1 text-xs'
                  >
                    <AgentAvatar
                      claw={agent}
                      className='size-7 shrink-0 object-contain p-0.5'
                    />
                    <span className='truncate'>{agent.label}</span>
                  </span>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </>
  )
}

export function SupportAccess() {
  return useMe().data?.localStaging ? (
    <StagingAccess />
  ) : (
    <ManagedSupportAccess />
  )
}

function ManagedSupportAccess() {
  const { data, isPending, isError } = useBackups()
  return (
    <div>
      <AccessHeader />
      {isPending ? (
        <LoadingItems label='Loading access grants' />
      ) : isError ? (
        <p role='alert' className='border-t px-5 py-3 text-sm'>
          Cannot read your agents. Try again.
        </p>
      ) : !data?.length ? (
        <p className='border-t px-5 py-3 text-sm text-muted-foreground'>
          No agents you manage.
        </p>
      ) : (
        data.map((b) => <AgentSupport key={b.claw} box={b} />)
      )}
    </div>
  )
}
