import { type CSSProperties, useContext, useState, useEffect } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowRight,
  Power,
  WifiOff,
  RefreshCw,
  LoaderCircle,
  PanelRight,
} from 'lucide-react'
import { useIllustration } from '@/lib/agent-palette'
import { type Claw, homeAgent, demo, useMe, useClaws } from '@/lib/api'
import { type Usage, useUsage, useAgentStatuses } from '@/lib/console-api'
import { money } from '@/lib/format'
import {
  useSelfHostedGateways,
  type SelfHostedGateway,
} from '@/lib/local-gateways-api'
import { useScope } from '@/lib/organisation-context'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton, LoadingValue } from '@/components/ui/skeleton'
import { AgentAvatar } from '@/components/agent-avatar'
import { GLYPHS } from '@/components/glyphs'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { useOrganisation } from '@/components/layout/use-organisation'
import { MascotPreview } from '@/components/mascot-preview'
import { MASCOTS, mascotOf } from '@/components/mascots'
import { OpenClawMark } from '@/components/openclaw-mark'
import { PixelGlyph } from '@/components/pixel-glyph'
import { agentPress } from '@/features/claws/agent-press'
import {
  GalleryLight,
  GalleryTracking,
} from '@/features/claws/gallery-tracking'
import { useLocalPrimary } from '@/features/claws/local-primary'
import { useGatewayAccess } from '@/features/claws/use-gateway-access'
import { AgentPicker } from '@/features/gateways/agent-picker'
import { GatewayContext } from '@/features/gateways/context'
import { accountFeatures } from '../settings/components/account-features'
import './agent-tile.css'
import { HomeLobster } from './home-lobster'

// Home, measured from the Blacksmith home (24 Nov 2026): an 845 px
// column in the middle of the window; the greeting; two 300 px cards side
// by side with a 14 px gap; then 131 px wide rows. Every card and row has
// 20 px padding, its own pixel glyph, and a hover state.
export function Home() {
  const { active } = useOrganisation()
  const picker = useContext(GatewayContext)
  const { data: me } = useMe()
  // The first name from Settings, General, else the whole name, exactly as
  // the person wrote it (25 Nov 2026).
  const first = me?.firstName || me?.name || ''
  return (
    <>
      <Header title='Home' />
      <Main>
        <div className='mx-auto flex min-h-[calc(100svh-6rem)] max-w-[845px] flex-col justify-center gap-3.5 py-6'>
          <div className='mb-2.5 flex items-center gap-2'>
            <h1 className='text-2xl font-normal tracking-tight text-strong'>
              {greeting()}
              {first && `, ${first}`}
            </h1>
            {demo && <Badge variant='outline'>Demo data</Badge>}
          </div>
          <div
            className='home-tiles'
            data-flow='Bubble'
            data-pinpoints='true'
            data-reveal='true'
            data-distort='true'
            data-trail-only='true'
            data-pointer-glow='false'
          >
            <GalleryTracking>
              <div className='grid gap-3.5 md:grid-cols-2'>
                {picker ? <AgentPicker data={picker} /> : <AgentTile />}
                <SupportTile />
              </div>
              <UsageRow />
              {active &&
                (active.role === 'owner' ||
                  active.role === 'admin' ||
                  accountFeatures(me, active.id)?.activity) && <ActivityRow />}
            </GalleryTracking>
          </div>
        </div>
      </Main>
    </>
  )
}

function greeting(hour = new Date().getHours()) {
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

const surface = 'rounded-md border bg-card'

// A big card: the picture at the top right, the name and one main button at
// the bottom left of the top part, a line, then one quieter link.
function Tile({
  destination,
  accent,
  className,
  picture,
  loading,
  title,
  tag,
  action,
  foot,
}: {
  destination?: React.ReactNode
  accent?: string
  className?: string
  loading?: boolean
  picture: React.ReactNode
  title: string
  tag?: React.ReactNode
  action: React.ReactNode
  foot: React.ReactNode
}) {
  return (
    <div
      style={
        accent ? ({ '--portrait-shell': accent } as CSSProperties) : undefined
      }
      className={cn(
        'group/tile flex min-h-[300px] flex-col px-5',
        surface,
        className
      )}
    >
      <div className='home-surface group/main relative -mx-5 flex flex-1 items-end px-5 pt-7 pb-4'>
        <GalleryLight />
        {destination}
        <div className='absolute top-7 right-7 transition-transform duration-300 motion-safe:group-hover/main:-translate-y-1'>
          {picture}
        </div>
        <div className='relative grid min-w-0 gap-2.5'>
          <div className='flex min-w-0 items-center gap-2'>
            <h2
              aria-label={loading ? title : undefined}
              className='truncate text-xl font-normal text-strong'
            >
              {loading ? <LoadingValue label={title} /> : title}
            </h2>
            {tag}
          </div>
          <div>{action}</div>
        </div>
      </div>
      <div className='home-surface border-t py-5'>
        <GalleryLight />
        {foot}
      </div>
    </div>
  )
}

const pill =
  'inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium outline-none transition-[filter] hover:brightness-110 focus-visible:ring-[3px] focus-visible:ring-ring/50'

function FootLink({
  to,
  glyph,
  title,
  text,
}: {
  to: '/team' | '/usage' | '/support' | '/create-agent'
  glyph: readonly string[]
  title: string
  text: string
}) {
  return (
    <Link
      to={to}
      className='group flex items-center gap-4 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
    >
      <span className='flex w-10 justify-center text-muted-foreground'>
        <PixelGlyph rows={[...glyph]} cell={5} />
      </span>
      <span className='min-w-0 flex-1'>
        <span className='block text-[13px] font-medium text-strong'>
          {title}
        </span>
        <span className='block text-[13px] text-muted-foreground'>{text}</span>
      </span>
      <ArrowRight className='size-4 text-muted-foreground transition-transform group-hover:translate-x-1' />
    </Link>
  )
}

// The accent tint sits over the
// card, and the mascot has no fill of its own (the platform mascot rule).
function HomePortrait({ claw }: { claw: Claw }) {
  const palette = useIllustration(claw)
  if (claw.appearance?.style === 'pixel')
    return <MascotPreview rows={MASCOTS[mascotOf(claw)]} cell={9} />
  if (
    !claw.appearance?.avatar &&
    !palette.saved &&
    (!claw.appearance?.palette ||
      ['crimson', 'red'].includes(claw.appearance.palette))
  )
    return <HomeLobster />
  return <AgentAvatar claw={claw} className='size-[108px]' />
}
function AgentTile() {
  const { data: claws, isPending, refetch } = useClaws()
  const [retrying, setRetrying] = useState(false)
  const claw = homeAgent(useAgentStatuses(claws))
  const { active } = useOrganisation()
  const primary = useLocalPrimary(active?.id)
  const lookup = useSelfHostedGateways(
    active && (primary.id || (claws !== undefined && !claw)) ? [active] : []
  )
  const local =
    lookup.gateways.find((g) => g.id === primary.id) ??
    (!claw && claws !== undefined ? lookup.gateways[0] : undefined)
  const pending = !local && (isPending || lookup.pending)
  const loaded = !!local || (claws !== undefined && (!!claw || !lookup.error))

  async function retry() {
    if (retrying) return
    setRetrying(true)
    try {
      await Promise.all([refetch(), lookup.error && lookup.retry()])
    } finally {
      setRetrying(false)
    }
  }

  return (
    <>
      <div role='status' className='sr-only'>
        {pending || retrying
          ? 'Loading agents'
          : !loaded
            ? 'Couldn’t load agents. Try again.'
            : claw || local
              ? 'Agent loaded'
              : 'Agent list is empty'}
      </div>
      <AgentCard
        claw={claw}
        local={local}
        loaded={loaded}
        isPending={pending}
        retrying={retrying}
        retry={() => void retry()}
      />
    </>
  )
}

function AgentCard({
  claw,
  local,
  loaded,
  isPending,
  retrying,
  retry,
}: {
  claw?: Claw
  local?: SelfHostedGateway
  loaded: boolean
  isPending: boolean
  retrying: boolean
  retry: () => void
}) {
  const { canCreate } = useOrganisation()
  const tint = 'bg-[color-mix(in_srgb,var(--primary)_10%,var(--card))]'
  const foot = (
    <FootLink
      to='/team'
      glyph={GLYPHS.invite}
      title='People'
      text='View members and agent access.'
    />
  )
  if (local) return <LocalPrimary key={local.id} gateway={local} foot={foot} />
  if (isPending && !retrying)
    return (
      <Tile
        className={tint}
        picture={
          <Skeleton
            aria-hidden
            className='size-24 motion-reduce:animate-none'
          />
        }
        loading
        title='Loading agents'
        action={
          <Skeleton
            aria-hidden
            className='h-8 w-24 rounded-full motion-reduce:animate-none'
          />
        }
        foot={foot}
      />
    )

  if (!loaded)
    return (
      <Tile
        className={tint}
        picture={null}
        loading={retrying}
        title={retrying ? 'Loading agents' : 'Couldn’t load agents'}
        action={
          <Button
            size='sm'
            className='rounded-full'
            aria-disabled={retrying}
            onClick={retry}
          >
            {retrying ? 'Retrying' : 'Try again'}
          </Button>
        }
        foot={foot}
      />
    )

  if (!claw)
    return (
      <Tile
        className={tint}
        picture={
          <span className='text-primary/40'>
            <HomeLobster />
          </span>
        }
        title='No agent yet'
        action={
          canCreate && (
            <Link
              to='/create-agent'
              className={cn(pill, 'bg-primary text-primary-foreground')}
            >
              Create agent
            </Link>
          )
        }
        foot={foot}
      />
    )
  const status =
    claw.status === 'updating'
      ? 'Updating'
      : claw.connection === 'stale' ||
          claw.status === 'offline' ||
          claw.status === 'off'
        ? 'Offline'
        : claw.status === 'online'
          ? 'Online'
          : 'Status unknown'
  const action =
    status === 'Offline' || status === 'Updating'
      ? status
      : claw.url
        ? 'Open Agent'
        : 'Agent details'
  return <PrimaryTile claw={claw} foot={foot} status={status} action={action} />
}

function LocalPrimary({
  gateway,
  foot,
}: {
  gateway: SelfHostedGateway
  foot: React.ReactNode
}) {
  const { remote, account, id, name } = gateway
  const [now, setNow] = useState(Date.now)
  const expiry = remote?.readyUntil
  useEffect(() => {
    if (!expiry || remote?.status !== 'ready') return
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, expiry - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [expiry, remote?.status])
  const state =
    remote?.status === 'ready' && now >= (expiry ?? 0)
      ? 'unavailable'
      : (remote?.status ?? 'disabled')
  const {
    canOpen,
    busy,
    reconnect,

    path,
  } = useGatewayAccess(gateway, state)
  const status = busy
    ? 'Connecting'
    : state === 'unavailable'
      ? 'Offline'
      : state === 'ready'
        ? 'Online'
        : state === 'paused'
          ? 'Disconnected'
          : 'Paired'
  const action = busy
    ? 'Connecting'
    : canOpen
      ? 'Open Agent'
      : status === 'Offline'
        ? status
        : reconnect
          ? state === 'disabled'
            ? 'Connect'
            : 'Reconnect'
          : 'Agent details'
  return (
    <>
      <PrimaryTile
        claw={{ name: id, label: name, account, url: path + '/open' }}
        foot={foot}
        local
        status={status}
        action={action}
        perform={
          action === 'Reconnect' || action === 'Connect' ? reconnect : undefined
        }
      />
    </>
  )
}

const actions = {
  'Open Agent': OpenClawMark,
  Connect: Power,
  Reconnect: Power,
  Updating: RefreshCw,
  Offline: WifiOff,
  Connecting: LoaderCircle,
  'Agent details': PanelRight,
}
function PrimaryTile({
  claw,
  foot,
  local,
  status,
  action,
  perform,
}: {
  claw: Claw
  foot: React.ReactNode
  local?: boolean
  status: string
  action: keyof typeof actions
  perform?: () => void
}) {
  const Icon = actions[action]
  const content = (
    <>
      {action === 'Open Agent' ? (
        <OpenClawMark outline className='size-4 shrink-0' />
      ) : (
        <Icon
          aria-hidden
          className={cn(
            'size-4 shrink-0',
            action === 'Connecting' && 'motion-safe:animate-spin'
          )}
        />
      )}
      <span>{action}</span>
    </>
  )
  const control = {
    ...agentPress,
    'aria-label': action,
    className:
      'relative z-20 home-agent-open agent-press inline-flex h-9 items-center rounded-full border px-[9px] text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring',
  }
  const palette = useIllustration(claw)
  const accent =
    claw.appearance?.style === 'pixel' ? 'var(--primary)' : palette.shell
  return (
    <Tile
      accent={accent}
      className='home-agent'
      destination={
        <Link
          to='/agents'
          aria-label={'View ' + claw.label + ' in Agents'}
          className='absolute inset-0 z-10 rounded-t-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'
          search={{
            account: claw.account ?? undefined,
            ...(local ? { local: claw.name } : { cloud: claw.name }),
          }}
        />
      }
      picture={
        <span className='text-primary'>
          {local ? (
            <AgentAvatar claw={claw} className='size-[108px]' />
          ) : (
            <HomePortrait claw={claw} />
          )}
        </span>
      }
      title={claw.label}
      tag={
        <span
          role='status'
          title={claw.version ? 'Version ' + claw.version : undefined}
          className='flex shrink-0 items-center gap-1.5 rounded-md border bg-background px-2 py-0.5 text-xs text-strong'
        >
          <span
            aria-hidden
            className={cn(
              'size-1.5 rounded-full',
              status === 'Online'
                ? 'bg-ok'
                : status === 'Offline'
                  ? 'bg-destructive'
                  : status === 'Updating' || status === 'Connecting'
                    ? 'bg-warn'
                    : 'bg-muted-foreground'
            )}
          />
          {status}
        </span>
      }
      action={
        perform || action === 'Connecting' ? (
          <button
            type='button'
            {...control}
            disabled={!perform}
            onClick={perform}
          >
            {content}
          </button>
        ) : action === 'Open Agent' ? (
          <a
            {...control}
            href={claw.url}
            target='_blank'
            rel='noopener noreferrer'
          >
            {content}
          </a>
        ) : (
          <Link
            {...control}
            to='/agents'
            search={{
              account: claw.account ?? undefined,
              ...(local ? { local: claw.name } : { cloud: claw.name }),
            }}
          >
            {content}
          </Link>
        )
      }
      foot={foot}
    />
  )
}

function SupportTile() {
  return (
    <Tile
      picture={
        <span className='text-strong/70'>
          <PixelGlyph rows={[...GLYPHS.support]} cell={9} />
        </span>
      }
      title='Support'
      action={
        <Link to='/support' className={cn(pill, 'bg-strong text-background')}>
          Contact support
        </Link>
      }
      foot={
        <FootLink
          to='/support'
          glyph={GLYPHS.requests}
          title='See your requests'
          text='Arc Forge answers each request here.'
        />
      }
    />
  )
}

// A wide row: the glyph, the name with an optional tag, one line of text,
// a picture on the right, and an arrow when it opens a page.
function WideRow({
  to,
  glyph,
  pulseGlyph = false,
  title,
  tag,
  text,
  picture,
}: {
  to?: '/usage' | '/activity'
  glyph: readonly string[]
  pulseGlyph?: boolean
  title: string
  tag?: React.ReactNode
  text: string
  picture: React.ReactNode
}) {
  const body = (
    <>
      <GalleryLight />
      <span className='flex w-[72px] shrink-0 justify-center text-strong'>
        <PixelGlyph rows={[...glyph]} cell={8} hoverPulse={pulseGlyph} />
      </span>
      <span className='min-w-0 flex-1'>
        <span className='flex items-center gap-2'>
          <span className='text-xl font-normal text-strong'>{title}</span>
          {tag}
        </span>
        <span className='mt-1 block max-w-sm text-[13px] leading-relaxed text-muted-foreground'>
          {text}
        </span>
      </span>
      <span className='shrink-0 max-sm:hidden'>{picture}</span>
      <ArrowRight
        className={cn(
          'size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-1',
          !to && 'invisible'
        )}
      />
    </>
  )
  const box = cn(
    'home-surface group flex min-h-[131px] items-center gap-5 px-5 outline-none',
    surface
  )
  return to ? (
    <Link
      to={to}
      className={cn(
        box,
        'transition-colors hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50'
      )}
    >
      {body}
    </Link>
  ) : (
    <div className={box}>{body}</div>
  )
}

const activityLines = ['w-4/5', 'w-2/3', 'w-1/2', 'w-3/4']

function ActivityMonitor() {
  return (
    <span
      aria-hidden
      className='block w-[clamp(7.5rem,33cqw,15rem)] rounded-md border bg-background/60 px-2.5 py-1.5'
    >
      <span className='mb-1 flex items-center gap-1 border-b pb-1.5'>
        <span className='size-1.5 rounded-full bg-muted-foreground/45 group-hover:bg-primary' />
        <span className='size-1.5 rounded-full bg-muted-foreground/25' />
        <span className='ms-auto h-0.5 w-5 rounded-full bg-muted-foreground/25' />
      </span>
      <span className='block h-12 overflow-hidden'>
        <span className='block motion-safe:group-hover:animate-[activity-log_3.2s_steps(4,end)_infinite]'>
          {[...activityLines, ...activityLines].map((width, i) => (
            <span
              key={i}
              className='grid h-4 grid-cols-[0.375rem_minmax(0,1fr)_1rem] items-center gap-2'
            >
              <span
                className={cn(
                  'size-1.5 rounded-[1px] bg-muted-foreground/40',
                  i % activityLines.length === 2 && 'group-hover:bg-primary'
                )}
              />
              <span
                className={cn(
                  'h-0.5 rounded-full bg-muted-foreground/35',
                  width
                )}
              />
              <span className='h-0.5 rounded-full bg-muted-foreground/20' />
            </span>
          ))}
        </span>
      </span>
    </span>
  )
}

// Usage's own picture: one pixel column for each day of the period, as tall
// as that day's AI cost. Days still to come show one faint base pixel. On
// hover the columns build up again from the bottom, day by day.
const BAR_ROWS = 8

// A heartbeat trace, for the hover when there is no usage yet.
const BEAT = [
  1, 1, 2, 3, 2, 1, 1, 4, 8, 3, 1, 2, 1, 1, 1, 2, 3, 2, 1, 1, 5, 7, 2, 1, 1, 2,
  3, 4, 2, 1,
]

// Grey and still at rest. On hover it comes alive (25 Nov 2026): the
// days rise in the accent and a pulse runs across them, left to right,
// again and again, like a heartbeat monitor. With no usage yet, the trace
// is a heartbeat shape.
function DailyBars({ usage }: { usage?: Usage }) {
  const days = usage ? periodDays(usage.periodStart, usage.periodEnd) : 30
  const costs = Array.from({ length: days }, (_, i) => usage?.daily[i]?.cost)
  const any = costs.some((c) => (c ?? 0) > 0)
  const top = Math.max(0, ...costs.map((c) => c ?? 0)) || 1
  const rest = costs.map((c) =>
    c === undefined ? 1 : Math.max(1, Math.round((c / top) * BAR_ROWS))
  )
  const live = any ? rest : rest.map((_, i) => BEAT[i % BEAT.length])
  return (
    <span
      aria-hidden
      className='grid w-[240px] gap-[2px]'
      style={{ gridTemplateColumns: `repeat(${days}, 1fr)` }}
    >
      {Array.from({ length: days * BAR_ROWS }, (_, i) => {
        const col = i % days
        const level = BAR_ROWS - Math.floor(i / days)
        const still = level <= rest[col]
        const alive = level <= live[col]
        return (
          <span
            key={i}
            className={cn(
              'relative aspect-square rounded-[1px] motion-safe:transition-colors',
              still && 'bg-muted-foreground/25',
              still && !alive && 'group-hover:bg-muted-foreground/15'
            )}
          >
            {alive && (
              <span
                className='absolute inset-0 origin-bottom scale-y-0 group-hover:scale-y-100 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-safe:group-hover:[transition-delay:var(--usage-rise-delay)]'
                style={
                  {
                    '--usage-rise-delay': `${col * 6 + (level - 1) * 22}ms`,
                  } as CSSProperties
                }
              >
                <span
                  className='block size-full rounded-[1px] bg-primary motion-safe:group-hover:animate-[beat_1.8s_ease-in-out_infinite]'
                  style={{ animationDelay: `${560 + col * 45 + level * 15}ms` }}
                />
              </span>
            )}
          </span>
        )
      })}
    </span>
  )
}

function periodDays(start: string, end: string) {
  const ms = Date.parse(end) - Date.parse(start)
  return Number.isFinite(ms) ? Math.min(31, Math.max(1, ms / 864e5 + 1)) : 30
}

function UsageRow() {
  const { multiple, blocked } = useScope()
  const legacy = useUsage()
  const usage = multiple || blocked ? undefined : legacy.data
  return (
    <WideRow
      to='/usage'
      glyph={GLYPHS.usage}
      title='Usage'
      text={
        usage
          ? `${money(usage.included.used, usage.currency)} of ${money(usage.included.limit, usage.currency)} AI use this month.`
          : 'AI use by agent, person and model.'
      }
      picture={<DailyBars usage={usage} />}
    />
  )
}

function ActivityRow() {
  return (
    <WideRow
      glyph={GLYPHS.activity}
      pulseGlyph
      title='Activity'
      to='/activity'
      text='Review sessions and organisation changes.'
      picture={<ActivityMonitor />}
    />
  )
}
