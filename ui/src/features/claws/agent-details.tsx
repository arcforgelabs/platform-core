import { useRef, useContext, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  Check,
  Copy,
  X,
  ArrowUpRight,
  Camera,
  Plug,
  Server,
  Users,
  ChartColumn,
  LifeBuoy,
  RefreshCw,
  DatabaseBackup,
  Power,
  Unlink,
  ChevronRight,
  Cloud,
} from 'lucide-react'
import { useIllustration } from '@/lib/agent-palette'
import { agentNotice } from '@/lib/agent-status'
import { demo, getJson, useMe, type Claw } from '@/lib/api'
import { useUpdateClaw } from '@/lib/backups-api'
import { isUpdating, useBackups, type ClawBackups } from '@/lib/console-api'
import { since } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { LoadingValue } from '@/components/ui/skeleton'
import { AgentAvatar } from '@/components/agent-avatar'
import { AgentNoticeContent } from '@/components/agent-notice'
import { useSystemAgents } from '../gateways/system-access'
import { AgentKind, CopyAgentUrl } from './agent-card-metadata'
import { states, archiveLabel, localErrorDetails } from './agent-labels'
import { agentPress } from './agent-press'
import { BackupStatus, DeleteBoxAction } from './claw-card'
import { AgentSelection } from './gallery-selection'
import type { Agent } from './index'
import { MascotPicker } from './mascot-picker'
import { ProfileName } from './profile-actions'
import { UnpairAgent } from './self-hosted-card'
import { useGatewayAccess } from './use-gateway-access'

function CopyErrorDetails({
  lastSeen,
  label,
}: {
  lastSeen: number | null
  label: string
}) {
  const [result, setResult] = useState<'copied' | 'failed'>()
  useEffect(() => {
    if (result !== 'copied') return
    const timer = window.setTimeout(() => setResult(undefined), 1500)
    return () => window.clearTimeout(timer)
  }, [result])
  const details = localErrorDetails(lastSeen)

  async function copy() {
    try {
      await navigator.clipboard.writeText(details)
      setResult('copied')
    } catch {
      setResult('failed')
    }
  }

  return (
    <>
      <button
        type='button'
        aria-label='Copy error details'
        title='Copy error details'
        onClick={copy}
        className='group/copy relative inline-flex items-center rounded-full bg-foreground/[0.06] px-2.5 py-1 text-xs font-medium text-destructive hover:bg-destructive/10 focus-visible:ring-2 focus-visible:ring-primary'
      >
        <span
          className={cn(
            'transition-opacity group-hover/copy:opacity-0 group-focus-visible/copy:opacity-0',
            result === 'copied' && 'opacity-0'
          )}
        >
          {label}
        </span>
        <span aria-hidden className='absolute inset-0 grid place-items-center'>
          {result === 'copied' ? (
            <Check className='size-3.5 text-ok' />
          ) : (
            <Copy className='size-3.5 opacity-0 transition-opacity group-hover/copy:opacity-100 group-focus-visible/copy:opacity-100' />
          )}
        </span>
      </button>
      <span role='status' className='sr-only'>
        {result === 'copied' && 'Error details copied'}
        {result === 'failed' && 'Copy failed. Select the error details below.'}
      </span>
      {result === 'failed' && (
        <div className='order-last min-w-0 basis-full pb-2 text-sm text-muted-foreground'>
          <p>Copy the details below by hand.</p>
          <textarea
            readOnly
            aria-label='Error details'
            className='mt-1 w-full rounded-md border p-2 text-xs'
            rows={6}
            value={details}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </>
  )
}

function CloudStatus({ claw }: { claw: Claw }) {
  const archived = claw.archive && claw.archive !== 'available'
  const notice = !archived && agentNotice(claw)
  const label =
    claw.archive && claw.archive !== 'available'
      ? archiveLabel[claw.archive]
      : notice ||
        (claw.status === 'online' ? 'Online' : claw.status) ||
        'Status unknown'
  const style = cn(
    'rounded-full bg-foreground/[0.06] px-2.5 py-1 text-xs font-medium first-letter:uppercase',
    claw.status === 'offline'
      ? 'text-destructive'
      : !notice && !archived && claw.status === 'online'
        ? 'text-ok'
        : 'text-muted-foreground'
  )
  return notice ? (
    <Dialog>
      <DialogTrigger
        className={cn(
          style,
          'flex items-center gap-1 hover:bg-foreground/10 hover:text-foreground'
        )}
        aria-label={`Open notification for ${claw.label}: ${notice}`}
      >
        {label}
        <ChevronRight size={12} />
      </DialogTrigger>
      <AgentNoticeContent agent={claw} />
    </Dialog>
  ) : (
    <span className={style}>{label}</span>
  )
}

function Portrait({ claw, local }: { claw: Claw; local: boolean }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const me = useMe().data
  const backups = useBackups()
  const editable =
    local ||
    (!claw.appearance?.syncAvatar && claw.appearance?.style !== 'pixel') ||
    (claw.appearance?.syncAvatar
      ? demo ||
        me?.accounts?.some((a) => a.id === claw.account && a.role !== 'member')
      : backups.data?.some((b) => b.claw === claw.name))
  const art = (
    <AgentAvatar claw={claw} className='size-full object-contain p-1.5' />
  )
  const frame =
    'relative grid size-20 shrink-0 place-items-center rounded-full bg-background/65 ring-1 ring-foreground/10'
  if (!editable) return <div className={frame}>{art}</div>
  return (
    <>
      <button
        ref={trigger}
        type='button'
        className={cn(
          frame,
          'group hover:ring-foreground/30 focus-visible:ring-2 focus-visible:ring-primary'
        )}
        aria-label={'Change avatar for ' + claw.label}
        aria-haspopup='dialog'
        onClick={() => setOpen(true)}
      >
        {art}
        <span className='absolute inset-0 grid place-content-center justify-items-center gap-0.5 rounded-full bg-black/65 text-[11px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100'>
          <Camera size={18} />
          Edit
        </span>
      </button>
      {open && (
        <MascotPicker
          claw={claw}
          open={open}
          onOpenChange={setOpen}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            trigger.current?.focus()
          }}
        />
      )}
    </>
  )
}
type Local = Extract<Agent, { kind: 'self-hosted' }>
const tileAction =
  'mt-auto flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs font-medium bg-foreground/[0.055] transition-colors enabled:hover:bg-foreground/10 [&:any-link:hover]:bg-foreground/10 disabled:opacity-50'
function Maintenance({
  claw,
  backup,

  updating,
}: {
  claw: Claw
  backup?: ClawBackups

  updating: boolean
}) {
  const [confirm, setConfirm] = useState(false)
  const latest = useQuery({
    queryKey: ['openclaw-release'],
    queryFn: () => getJson<{ version: string }>('/api/me/openclaw-release'),
    enabled: !!claw.version,
    staleTime: 3600000,
    retry: false,
  }).data?.version
  const newer =
    latest &&
    claw.version &&
    /^\d{4}\.\d{1,2}\.\d{1,2}$/.test(claw.version) &&
    latest.localeCompare(claw.version, 'en', { numeric: true }) > 0
  const update = useUpdateClaw()
  const job = backup?.update
  const busy = updating
  const canUpdate =
    backup &&
    (!claw.archive || claw.archive === 'available') &&
    claw.status !== 'offline' &&
    claw.status !== 'off' &&
    claw.connection !== 'stale'
  const state =
    !busy && job
      ? {
          queued: 'Update queued',
          running: 'Updating',
          done: 'Updated',
          failed: 'Update failed',
        }[job.state]
      : undefined
  return (
    <section>
      <h3 className='flex h-6 items-center gap-2 font-medium'>
        <RefreshCw
          className={cn(
            'size-4',
            updating
              ? 'text-warn motion-safe:animate-[spin_2s_linear_infinite]'
              : 'text-muted-foreground'
          )}
        />
        OpenClaw
      </h3>
      <p className='text-xs wrap-anywhere text-muted-foreground'>
        {claw.version || 'Version unknown'}
      </p>
      {newer && !busy && (
        <p className='text-xs font-medium text-primary'>{latest} available</p>
      )}
      {state && (
        <p
          role='status'
          className={cn(
            'text-xs',
            job?.state === 'failed'
              ? 'text-destructive'
              : 'text-muted-foreground'
          )}
        >
          {state}
          {job && ' · ' + since(job.at)}
        </p>
      )}
      {update.isError && (
        <p role='alert' className='text-xs text-destructive'>
          {update.error.message}
        </p>
      )}
      {newer && !backup && !busy ? (
        <a
          className={tileAction}
          href={'https://www.npmjs.com/package/openclaw/v/' + latest}
          target='_blank'
          rel='noreferrer'
        >
          View release
          <ArrowUpRight size={14} />
        </a>
      ) : (
        <button
          type='button'
          disabled={!canUpdate || busy || !!backup?.job || update.isPending}
          className={cn(
            tileAction,
            busy && 'disabled:opacity-100',

            updating && 'text-warn'
          )}
          onClick={() => setConfirm(true)}
        >
          {updating
            ? job?.state === 'queued'
              ? 'Queued'
              : 'Updating'
            : update.isPending
              ? 'Requesting…'
              : backup?.job
                ? 'Busy'
                : job?.state === 'failed'
                  ? 'Retry update'
                  : 'Update'}
          {!busy && <ChevronRight size={14} aria-hidden />}
        </button>
      )}
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent className='sm:max-w-sm'>
          <DialogTitle>Update OpenClaw for {claw.label}?</DialogTitle>
          <DialogDescription>
            The gateway may restart and interrupt other agents on this machine.
          </DialogDescription>
          <div className='flex justify-end gap-2'>
            <Button variant='outline' onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button
              disabled={!canUpdate || busy || !!backup?.job || update.isPending}
              onClick={() => {
                setConfirm(false)
                update.mutate(claw.name)
              }}
            >
              Start update
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  )
}

function LocalActions({ agent, blocked }: { agent: Local; blocked: boolean }) {
  const { gateway, status } = agent
  const { remote } = gateway
  const access = useGatewayAccess(gateway, status)
  if (!remote && !blocked)
    return (
      <section className='space-y-2 rounded-2xl border bg-background/40 p-4'>
        <h3 className='font-medium'>Connection setup</h3>
        <p className='text-sm text-muted-foreground'>
          {gateway.name} is paired. Console still needs a private connection to
          this computer before you can open chat.
        </p>
        <Button asChild variant='outline' className='w-full rounded-full'>
          <Link
            to='/support'
            search={{ account: gateway.account, compose: true }}
          >
            <LifeBuoy /> Get connection help
          </Link>
        </Button>
      </section>
    )
  const canChange =
    !blocked &&
    status !== 'updating' &&
    gateway.owner &&
    remote?.canManage &&
    !access.busy
  const launch = (
    <>
      Open agent <ArrowUpRight aria-hidden />
    </>
  )
  return (
    <>
      <div className='flex gap-2 [&>*]:rounded-full [&>a]:h-10 [&>button]:h-10'>
        {blocked || !access.canOpen ? (
          <Button disabled variant='secondary' className='flex-1'>
            Open agent
          </Button>
        ) : (
          <Button asChild className='flex-1'>
            <a
              href={access.path + '/open'}
              target='_blank'
              rel='noopener noreferrer'
            >
              {launch}
            </a>
          </Button>
        )}
        <Button
          variant='outline'
          {...agentPress}
          className='agent-press'
          disabled={!canChange}
          onClick={() => {
            if (canChange && remote)
              access.change.mutate({
                enabled: !remote.enabled,
                revision: remote.revision,
              })
          }}
        >
          <Power />
          {remote?.enabled
            ? 'Disconnect'
            : status === 'disabled'
              ? 'Connect'
              : 'Reconnect'}
        </Button>
      </div>
    </>
  )
}

function Overview({
  claw,
  local,
  backup,
  pending,

  updating,
}: {
  claw: Claw
  local?: Local
  backup?: ClawBackups
  pending: boolean

  updating: boolean
}) {
  const offline = local
    ? local.status === 'unavailable'
    : claw.status === 'offline' ||
      claw.status === 'off' ||
      claw.connection === 'stale'

  const last = backup?.points.reduce(
    (latest, p) => (p.at > latest ? p.at : latest),
    ''
  )
  const checks = claw.checks ?? []
  const known = checks.filter((c) => c.state !== 'unknown')
  const me = useMe().data
  const account = claw.account
  const inventory =
    !!account &&
    (me?.inventoryAccount === account ||
      !!me?.inventoryAccounts?.includes(account))
  const agents = useSystemAgents(
    inventory ? account : undefined,
    me?.uid,
    inventory
  )
  const matches = inventory
    ? agents?.filter((a) =>
        local
          ? 'gatewayId' in a && a.gatewayId === local.gateway.id
          : a.agentId === claw.name
      )
    : undefined
  const pluginAgent = matches?.length === 1 ? matches[0].agentId : undefined
  const open =
    (!claw.archive || claw.archive === 'available') &&
    (offline || updating || !claw.url ? (
      <Button disabled variant='secondary' className='h-10 flex-1 rounded-full'>
        Open agent <ArrowUpRight />
      </Button>
    ) : (
      <Button
        {...agentPress}
        className='agent-press h-10 flex-1 rounded-full'
        asChild
      >
        <a href={claw.url} target='_blank' rel='noopener noreferrer'>
          Open agent <ArrowUpRight aria-hidden />
        </a>
      </Button>
    ))
  const support = offline && !updating && (
    <Link
      to='/support'
      search={{
        account,
        compose: true,
        agent: local ? undefined : claw.name,
      }}
    >
      <LifeBuoy className='text-primary' /> Support
    </Link>
  )
  const actions = (
    <div className='flex flex-wrap items-center gap-2'>{open}</div>
  )
  const history = (
    <section className='space-y-2'>
      <div className='flex items-center justify-between gap-2'>
        <h3 className='font-medium'>Availability</h3>
        <span className='text-xs text-muted-foreground'>
          {known.length
            ? known.filter((c) => c.state === 'ok').length +
              ' of ' +
              known.length +
              ' checks passed'
            : local?.gateway.remote?.lastSeen
              ? 'Last seen ' +
                since(new Date(local.gateway.remote.lastSeen).toISOString())
              : 'No reports yet'}
        </span>
      </div>
      {known.length ? (
        <div
          className='flex gap-1'
          role='group'
          aria-label='Recent checks, oldest first'
        >
          {checks.map((check, i) => (
            <span
              key={i}
              title={check.at + ' ' + check.state}
              className={cn(
                'h-2 max-w-4 flex-1 rounded-[1px]',
                check.state === 'ok'
                  ? 'bg-ok'
                  : check.state === 'down'
                    ? 'bg-destructive'
                    : 'bg-muted-foreground/30'
              )}
            >
              <span className='sr-only'>{check.state}</span>
            </span>
          ))}
        </div>
      ) : (
        <div
          aria-hidden
          className='h-2 bg-[repeating-linear-gradient(to_right,currentColor_0_10px,transparent_10px_14px)] opacity-20'
        />
      )}
    </section>
  )

  const recovery = (
    <section>
      <h3 className='-ms-2 flex h-6 items-center font-medium'>
        {backup || pending ? (
          <BackupStatus backup={backup} pending={pending} />
        ) : (
          <DatabaseBackup className='mx-2 size-4 text-muted-foreground' />
        )}
        Backups
      </h3>
      <p className='text-xs text-muted-foreground'>
        {pending ? (
          <LoadingValue />
        ) : !backup ? (
          'Unavailable'
        ) : last ? (
          since(last)
        ) : (
          'No backup yet'
        )}
      </p>
      {backup ? (
        <Link
          to='/agents'
          search={{ account, backup: claw.name }}
          className={tileAction}
        >
          Manage
          <ChevronRight size={14} aria-hidden />
        </Link>
      ) : (
        <button disabled className={tileAction}>
          Manage
          <ChevronRight size={14} />
        </button>
      )}
    </section>
  )
  const tools = !account ? (
    support
  ) : (
    <nav
      aria-label='Shortcuts'
      className={cn(
        'grid gap-1 border-t pt-3 text-xs font-medium [&_a]:flex [&_a]:flex-col [&_a]:items-center [&_a]:gap-2 [&_a]:rounded-xl [&_a]:py-2.5 [&_a]:transition-colors [&_a:hover]:bg-foreground/[0.06] [&_a:hover]:text-primary [&_svg]:size-[18px] [&_svg]:stroke-[1.6]',
        support ? 'grid-cols-5' : 'grid-cols-4'
      )}
    >
      {pluginAgent ? (
        <Link
          to='/customize'
          search={{ account, agent: pluginAgent, section: 'plugins' }}
        >
          <Plug />
          Plugins
        </Link>
      ) : (
        <button
          disabled
          className='flex flex-col items-center gap-2 py-2.5 opacity-40'
        >
          <Plug />
          Plugins
        </button>
      )}
      <Link to='/systems' search={{ account }}>
        <Server />
        Systems
      </Link>
      <Link to='/team' search={{ account }} aria-label='Team access'>
        <Users />
        Team
      </Link>
      <Link to='/usage' search={{ account }}>
        <ChartColumn />
        Usage
      </Link>
      {support}
    </nav>
  )
  return (
    <>
      {local ? <LocalActions agent={local} blocked={updating} /> : actions}

      <div className='grid grid-cols-2 gap-3 [&>section]:flex [&>section]:min-w-0 [&>section]:flex-col [&>section]:gap-1.5 [&>section]:rounded-2xl [&>section]:border [&>section]:bg-background/40 [&>section]:p-3.5 [&>section>p]:pb-2 [&>section>p]:tabular-nums'>
        <Maintenance
          claw={offline ? { ...claw, status: 'offline' } : claw}
          backup={backup}

          updating={updating}
        />
        {recovery}
      </div>
      {updating && (
        <p role='status' className='text-xs text-muted-foreground'>
          {backup?.update?.state === 'queued'
            ? 'Update queued'
            : 'Updating OpenClaw'}
          {backup?.update && ' · ' + since(backup.update.at)}
        </p>
      )}
      {history}
      {tools}
    </>
  )
}

export function AgentDetails(props: {
  agent: Agent
  compact: boolean
  close: () => void
}) {
  return <SelectedDetails key={props.agent.id} {...props} />
}
function SelectedDetails({
  agent,
  compact,
  close,
}: {
  agent: Agent
  compact: boolean
  close: () => void
}) {
  const name = agent.kind === 'native' ? agent.claw.label : agent.gateway.name
  const selection = useContext(AgentSelection)
  const portrait =
    agent.kind === 'native'
      ? agent.claw
      : {
          account: agent.gateway.account,
          name: agent.gateway.id,
          label: name,
          url: '',
        }
  const backups = useBackups()
  const backup =
    agent.kind === 'native'
      ? backups.data?.find((b) => b.claw === agent.claw.name)
      : undefined
  const updating =
    agent.kind === 'native'
      ? agent.claw.status === 'updating' || isUpdating(backup)
      : agent.status === 'updating'
  const palette = useIllustration(portrait)
  const accent =
    selection &&
    !(agent.kind === 'native' && agent.claw.appearance?.style === 'pixel')
      ? palette.shell
      : undefined
  const body = (
    <div key={agent.id} className='space-y-3 text-sm'>
      <header className='relative isolate -mx-5 -mt-5 flex flex-col items-center gap-2 overflow-hidden px-5 pt-6 pb-1 text-center'>
        <div
          aria-hidden
          style={{ color: accent ?? 'var(--primary)' }}
          className='pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top_left,currentColor,transparent_75%)] opacity-10'
        />
        <div
          aria-hidden
          style={{ color: accent }}
          className='pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(currentColor_0.8px,transparent_1px)] mask-b-from-10% bg-size-[12px_12px] opacity-[0.09]'
        />
        <Portrait claw={portrait} local={agent.kind !== 'native'} />
        <div className='flex max-w-full flex-col items-center gap-1'>
          {agent.kind === 'native' ? (
            <>
              <ProfileName claw={agent.claw} />
              <div className='flex items-center gap-2'>
                {updating ? (
                  <span className='text-xs text-warn'>Updating</span>
                ) : (
                  <CloudStatus claw={agent.claw} />
                )}
                <span className='flex items-center gap-1.5 text-xs text-muted-foreground'>
                  <Cloud size={14} />
                  Cloud agent
                </span>
              </div>
            </>
          ) : (
            <>
              <h2 className='text-xl font-semibold tracking-tight wrap-anywhere'>
                {name}
              </h2>
              <div className='flex flex-wrap items-center justify-center gap-2'>
                {agent.status === 'unavailable' && !updating ? (
                  <CopyErrorDetails
                    lastSeen={agent.gateway.remote?.lastSeen ?? null}
                    label={states.unavailable.label}
                  />
                ) : (
                  <p
                    role='status'
                    className={cn(
                      'rounded-full bg-foreground/[0.06] px-2.5 py-1 text-xs font-medium',
                      updating
                        ? 'text-warn'
                        : agent.status === 'ready'
                          ? 'text-ok'
                          : 'text-muted-foreground'
                    )}
                  >
                    {updating ? 'Updating' : states[agent.status].label}
                  </p>
                )}
                <span className='flex items-center text-xs text-muted-foreground'>
                  <AgentKind local />
                  Local agent
                </span>
              </div>
            </>
          )}
        </div>
        <CopyAgentUrl
          local={agent.kind === 'self-hosted' ? agent.gateway : undefined}
          url={portrait.url}
          label={name}
          showHost
        />
        {!compact && (
          <Button
            variant='ghost'
            size='icon'
            className='absolute end-2 top-2 rounded-full text-muted-foreground'
            aria-label='Close details'
            onClick={close}
          >
            <X />
          </Button>
        )}
      </header>

      <Overview
        claw={portrait}
        local={agent.kind === 'self-hosted' ? agent : undefined}
        backup={backup}
        pending={agent.kind === 'native' && backups.isPending}

        updating={updating}
      />
      {agent.kind === 'native' ? (
        <DeleteBoxAction claw={agent.claw} />
      ) : (
        <div className='border-t'>
          {agent.gateway.owner && !updating ? (
            <UnpairAgent gateway={agent.gateway} />
          ) : (
            <Button variant='outline' className='mt-3 w-full' disabled>
              <Unlink />
              Unpair agent
            </Button>
          )}
        </div>
      )}
    </div>
  )
  return compact ? (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        onEscapeKeyDown={(e) => {
          if (e.target instanceof HTMLInputElement) e.preventDefault()
        }}
        className='max-h-[90dvh] overflow-y-auto p-5'
      >
        <DialogTitle className='sr-only'>Agent details</DialogTitle>
        <DialogDescription className='sr-only'>{name}</DialogDescription>
        {body}
      </DialogContent>
    </Dialog>
  ) : (
    <aside
      aria-label='Agent details'
      className='agent-profile sticky top-4 max-h-[calc(100dvh-6rem)] justify-self-end overflow-y-auto rounded-3xl border bg-card p-5'
    >
      {body}
    </aside>
  )
}
