import {
  createContext,
  type RefObject,
  useContext,
  useRef,
  useState,
} from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  Bookmark,
  Crown,
  WifiOff,
  Power,
  Archive,
  ArchiveRestore,
  CircleAlert,
  CircleHelp,
  DatabaseBackup,
  Ellipsis,
  LifeBuoy,
  LoaderCircle,
  Maximize2,
  Pencil,
  Star,
  Trash2,
  Undo2,
} from 'lucide-react'
import { toast } from 'sonner'
import { useIllustration } from '@/lib/agent-palette'
import { type AgentPicture, useBlobMotion } from '@/lib/agent-picture'
import { agentNotice, lastState } from '@/lib/agent-status'
import { type Claw, demo, useMe, sendJson } from '@/lib/api'
import {
  type ClawBackups,
  useBackups,
  useBoxRemoval,
  useBoxResizes,
} from '@/lib/console-api'
import { since } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { AgentNoticeContent } from '@/components/agent-notice'
import { AsciiArt } from '@/components/ascii-art'
import { mascotOf } from '@/components/mascots'
import { OpenClawMark } from '@/components/openclaw-mark'
import { PixelRain, type Pointer } from '@/components/pixel-rain'
import {
  AgentKind,
  AgentStatus,
  CopyAgentUrl,
  MetadataIcon,
} from './agent-card-metadata'
import { archiveLabel, localErrorDetails } from './agent-labels'
import { AgentLocation, type LocalPlacement } from './agent-location'
import { AgentMenuItems, AgentMenuContent } from './agent-menu-items'
import { AgentNameInput } from './agent-name'
import { agentPress } from './agent-press'
import { ArchiveBox } from './archive-box'
import { DeleteBox } from './delete-box'
import {
  DisconnectedBricks,
  OfflineStreams,
  maxStreams,
  maxBricks,
  PrimaryMarker,
} from './gallery-selection'
import { GalleryLight } from './gallery-tracking'
import { LobsterPortrait } from './lobster-portrait'
import { useLocalPrimary } from './local-primary'
import { ResizeBox } from './resize-box'
import { UpdateButton } from './update-feed'
import { useRename } from './use-agent-rename'

export function BackupStatus({
  backup,
  pending,
}: {
  backup?: ClawBackups
  pending: boolean
}) {
  const last = backup?.points.reduce(
    (latest, point) => (point.at > latest ? point.at : latest),
    ''
  )
  const lastBackup = last ? `Last backup ${since(last)}` : undefined
  const label = pending
    ? 'Loading backup status'
    : !backup || backup.state === 'unknown'
      ? 'Backup status unavailable'
      : backup.state === 'off'
        ? 'Scheduled backups off'
        : (lastBackup ?? 'No backup yet')
  return (
    <MetadataIcon
      label={label}
      detail={backup?.state === 'off' ? lastBackup : undefined}
      className={cn(backup?.state === 'on' && (last ? 'text-ok' : 'text-warn'))}
    >
      <DatabaseBackup aria-hidden />
    </MetadataIcon>
  )
}

// Keep each agent’s assigned artwork when the global picture chooser is absent.
function CardPicture({
  illustration,
  claw,
  picture,
  row,
  tall = false,
  hover,
  pointer,
  children,
}: {
  illustration: ReturnType<typeof useIllustration>
  claw: Claw
  picture: AgentPicture
  row: boolean
  tall?: boolean
  hover: boolean
  pointer: React.RefObject<Pointer>
  children: React.ReactNode
}) {
  const lobster = picture === 'lobsterdex'
  const avatar = illustration.image
  const avatarPalette = avatar?.match(
    /^\/lobsterdex\/([a-z0-9_-]+)\.svg$/i
  )?.[1]
  const drift = useBlobMotion() === 'drift'
  return (
    <div
      className={cn(
        'agent-artwork relative flex items-center justify-center overflow-hidden',
        lobster
          ? 'artwork-illustrated'
          : picture === 'pixel'
            ? 'text-primary'
            : 'artwork-ascii text-primary/70',
        row
          ? 'min-h-28 w-20 shrink-0 self-stretch min-[480px]:w-28 sm:min-h-32 sm:w-40'
          : tall
            ? 'h-56'
            : 'h-36'
      )}
    >
      {lobster && avatarPalette ? (
        <LobsterPortrait palette={avatarPalette} small={row} />
      ) : lobster && avatar ? (
        <img
          alt=''
          className={cn(
            'avatar-photo rounded-full object-cover object-center',
            row ? 'size-full' : 'size-24'
          )}
          src={avatar}
        />
      ) : lobster ? (
        <LobsterPortrait palette={illustration.id} small={row} />
      ) : picture === 'pixel' ? (
        <PixelRain
          mascot={mascotOf(claw)}
          active={hover}
          pointer={pointer}
          sprite={row ? 5 : 7}
          className='absolute inset-0'
        />
      ) : (
        <AsciiArt
          seed={claw.name}
          drift={drift}
          className='absolute inset-0 flex items-center justify-center [mask-image:radial-gradient(ellipse_at_center,black_55%,transparent_100%)]'
        />
      )}
      {children}
    </div>
  )
}

// Keep the rain behind a solid surface, even while the icon changes colour.
export const artworkControl =
  'artwork-control rounded-full bg-card dark:bg-card transition-colors hover:bg-card dark:hover:bg-card hover:border-primary/60 hover:text-primary focus-visible:border-primary/60 focus-visible:text-primary data-[state=open]:border-primary/60 data-[state=open]:text-primary motion-reduce:transition-none'

// Only hide controls when the pointer can reveal them. Keep keyboard and menu access.
const revealOnCard =
  'opacity-0 group-hover/card:opacity-100 group-has-[:focus-visible]/card:opacity-100 group-has-[[data-state=open]]/card:opacity-100 [@media(hover:none)]:opacity-100 [@media(any-pointer:coarse)]:opacity-100'

export function ClawCard({
  selected = false,
  profileShortcut,
  offline,
  claw,
  layout = 'poster',
  details = false,
}: {
  selected?: boolean
  claw: Claw
  profileShortcut?: () => void
  offline?: boolean
  details?: boolean
  // feature: the poster with a taller picture, for the main agent on Home.
  layout?: 'poster' | 'row' | 'feature'
}) {
  const row = layout === 'row'
  const { data: me } = useMe()
  const readOnly = claw.connection && claw.connection !== 'connected'
  const canRename =
    demo ||
    me?.accounts?.some(
      (account) =>
        account.id === claw.account &&
        (account.role === 'owner' || account.role === 'admin')
    ) === true
  const { data: backups, isPending: backupsPending } = useBackups()
  // The backups list includes only agents this owner or admin can manage.
  const backup = backups?.find((item) => item.claw === claw.name)
  const rename = useRename(claw)
  const [editingName, setEditingName] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const actions = (
    <ClawActions
      profileShortcut={profileShortcut}
      claw={claw}
      split={!row}
      menuButton={menuButton}
      renamePending={Boolean(readOnly) || rename.isPending || editingName}
      onRename={canRename ? () => setEditingName(true) : undefined}
    />
  )
  const nameSize = row ? 'text-base font-medium' : 'text-xl'
  return (
    <AgentCardFrame
      selected={selected}
      claw={claw}
      layout={layout}
      details={details}
      offline={offline}
      onDetails={
        offline || claw.status === 'updating' ? profileShortcut : undefined
      }
      canOpen={!!claw.url && (!claw.archive || claw.archive === 'available')}
      actions={actions}
      editor={
        editingName &&
        !readOnly && (
          <AgentNameInput
            claw={claw}
            className={nameSize}
            onFinish={(label, restoreFocus) => {
              setEditingName(false)
              if (
                label !== undefined &&
                (label.trim() !== claw.label || claw.nameUpdate)
              )
                rename.mutate(label)
              if (restoreFocus) menuButton.current?.focus()
            }}
          />
        )
      }
      metadata={
        <>
          {' '}
          {details && claw.archive && claw.archive !== 'available' && (
            <StatusIcon claw={claw} />
          )}
          {!details && (
            <>
              <StatusIcon claw={claw} />
              <AgentKind />
              <CopyAgentUrl key={claw.url} url={claw.url} label={claw.label} />
              <BackupStatus backup={backup} pending={backupsPending} />
            </>
          )}
        </>
      }
    />
  )
}

const MenuState = createContext<((open: boolean) => void) | undefined>(
  undefined
)
export function AgentMenu({ children }: { children: React.ReactNode }) {
  const onOpenChange = useContext(MenuState)
  return (
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      {children}
    </DropdownMenu>
  )
}

// Interleave lanes so lower densities still cover the portrait. Negative
// delays start each stream partway through its fall, even on first hover.
const streams = Array.from({ length: maxStreams }, (_, i) => (
  <i
    key={i}
    style={
      {
        left: ((0.5 + ((i * 7 + 4) % maxStreams)) * 100) / maxStreams + '%',
        '--phase': -((i * 0.618 + 0.34) % 1),
        '--pace': 0.78 + ((i * 37) % 53) / 100,
        '--length': 0.62 + ((i * 17) % 39) / 100,
        '--light': 0.55 + ((i * 29) % 46) / 100,
      } as React.CSSProperties
    }
  />
))

const fragments = Array.from({ length: maxBricks }, (_, i) => (
  <i
    key={i}
    style={
      {
        '--angle': i * 137.508 + 'deg',
        '--radius': 30 + ((i * 13) % 16) + '%',
        '--pace': 0.72 + ((i * 31) % 63) / 100,
        '--offset': -((i * 443) % 1500) + 'ms',
      } as React.CSSProperties
    }
  />
))

export function AgentCardFrame({
  selected = false,
  offline = false,
  claw,
  layout,
  details,
  canOpen,
  actions,
  editor,
  metadata,
  placement,
  onDetails,
}: {
  selected?: boolean
  offline?: boolean
  claw: Claw
  layout: 'poster' | 'row' | 'feature'
  details: boolean
  canOpen: boolean
  actions: React.ReactNode
  editor?: React.ReactNode
  onDetails?: () => void
  placement?: LocalPlacement
  metadata?: React.ReactNode
}) {
  const marker = useContext(PrimaryMarker)
  const row = layout === 'row'
  const nameSize = row ? 'text-base font-medium' : 'text-xl'
  const picture: AgentPicture =
    claw.appearance?.style === 'pixel' ? 'pixel' : 'lobsterdex'
  const illustration = useIllustration(claw)
  const openLink = useRef<HTMLAnchorElement>(null)
  const [nearOpen, setNearOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [hover, setHover] = useState(false)
  const pointer = useRef<Pointer>({ x: 0.5, y: 0.5, at: 0, inside: false })
  const indicator = useRef<HTMLButtonElement>(null)
  const connection = placement?.status
  const updating = connection === 'updating' || claw.status === 'updating'
  const streamCount = useContext(OfflineStreams)
  const brickCount = useContext(DisconnectedBricks)
  const broken = offline || connection === 'unavailable'

  const off = connection === 'paused' || connection === 'disabled'
  const issue =
    connection === 'paused'
      ? 'Disconnected'
      : connection === 'disabled'
        ? 'Paired'
        : 'Offline'
  async function copyIssue() {
    const message = placement
      ? localErrorDetails(placement.lastSeen ?? null)
      : 'Arc Forge Console — Cloud agent — ' +
        (claw.connection === 'stale' ? 'Connection lost' : 'Gateway offline')
    try {
      await navigator.clipboard.writeText(message)
      toast.success('Error details copied')
    } catch {
      onDetails?.()
      toast.error('Could not copy error details')
    }
  }
  const powerButton = off && placement?.reconnect && (
    <button
      type='button'
      {...agentPress}
      ref={indicator}
      data-near={nearOpen}
      onClick={placement.reconnect}
      aria-label={
        (connection === 'disabled' ? 'Connect ' : 'Reconnect ') + claw.label
      }
      className='connection-control row-open power'
    >
      <Power aria-hidden size={16} />
      <span aria-hidden className='issue-label'>
        {connection === 'disabled' ? 'Connect' : 'Reconnect'}
      </span>
    </button>
  )
  const busy = placement?.connecting ? 'Connecting' : 'Disconnecting'
  const openButton = updating ? (
    onDetails ? (
      <UpdateButton
        onDetails={onDetails}
        name={claw.label}
        near={nearOpen}
        indicator={indicator}
      />
    ) : (
      <span role='status'>Updating</span>
    )
  ) : placement?.connecting || placement?.disconnecting ? (
    <span
      role='status'
      className='joining'
      data-power-on={placement.connecting}
      aria-label={busy + ' ' + claw.label}
    >
      <i aria-hidden />
      {busy}
    </span>
  ) : powerButton && !canOpen ? (
    powerButton
  ) : onDetails && (!placement || (!canOpen && connection !== 'ready')) ? (
    <button
      type='button'
      {...agentPress}
      ref={indicator}
      data-near={nearOpen}
      title={off ? 'Connection details' : 'Copy error details'}
      onClick={off ? onDetails : copyIssue}
      aria-label={
        off
          ? claw.label + ' · Connection details'
          : 'Copy offline error for ' + claw.label
      }
      className={'connection-control row-open ' + (off ? 'power' : 'diagnose')}
    >
      {off ? (
        <Power aria-hidden size={16} />
      ) : (
        <WifiOff aria-hidden size={16} />
      )}
      <span aria-hidden className='issue-label'>
        {issue}
      </span>
    </button>
  ) : (
    canOpen && (
      <a
        {...agentPress}
        ref={openLink}
        data-restored={placement?.restored || undefined}
        data-near={nearOpen}
        href={claw.url}
        target='_blank'
        rel='noopener noreferrer'
        aria-label={`Open ${claw.label}`}
        className={cn(
          buttonVariants({ variant: 'outline', size: 'icon' }),
          artworkControl,
          'group/open w-auto gap-0 px-[9px] duration-200',
          row || details
            ? 'row-open'
            : [revealOnCard, 'absolute start-4 bottom-4 z-[2]']
        )}
      >
        <OpenClawMark outline className='size-4 shrink-0' />
        <span
          aria-hidden
          className='max-w-0 overflow-hidden text-sm font-medium whitespace-nowrap opacity-0 transition-all duration-200 group-focus-visible/open:ms-1.5 group-focus-visible/open:me-1 group-focus-visible/open:max-w-16 group-focus-visible/open:opacity-100 group-data-[near=true]/open:ms-1.5 group-data-[near=true]/open:me-1 group-data-[near=true]/open:max-w-16 group-data-[near=true]/open:opacity-100 motion-reduce:transition-none [@media(any-pointer:coarse)]:ms-1.5 [@media(any-pointer:coarse)]:me-1 [@media(any-pointer:coarse)]:max-w-16 [@media(any-pointer:coarse)]:opacity-100'
        >
          Open
        </span>
      </a>
    )
  )
  return (
    <Card
      data-selected={selected || undefined}
      data-power-down={
        placement?.disconnecting || placement?.poweredDown || undefined
      }
      title={
        updating
          ? undefined
          : placement
            ? (
                {
                  updating: 'Updating',
                  ready: 'Ready to open',
                  paused: 'Disconnected',
                  disabled: 'Access off',
                  unavailable: 'Can’t connect',
                } as const
              )[placement.status]
            : claw.status || 'Status unknown'
      }
      style={
        picture === 'lobsterdex'
          ? ({
              '--artwork-shell': illustration.shell,
            } as React.CSSProperties)
          : undefined
      }
      onPointerEnter={() => {
        pointer.current.inside = true
        setHover(true)
      }}
      onPointerCancel={() => setNearOpen(false)}
      onPointerLeave={() => {
        setNearOpen(false)
        pointer.current.inside = false
        setHover(false)
      }}
      // On the Card, so the mascot follows the pointer anywhere on the card
      // (24 Nov 2026).
      onPointerMove={(e) => {
        const link = openLink.current ?? indicator.current
        if (link && e.pointerType === 'mouse') {
          // Gallery pills expand equally on both sides. Their center stays
          // fixed while the icon moves, so approaching from either side works.
          const centered = row && details
          const radius = centered ? 26 : 136
          const mark = centered
            ? link.getBoundingClientRect()
            : link.querySelector('svg')?.getBoundingClientRect()
          if (mark) {
            const dx = e.clientX - (mark.left + mark.width / 2)
            const dy = e.clientY - (mark.top + mark.height / 2)
            setNearOpen(
              e.currentTarget.contains(e.target as Node) &&
                (link.contains(e.target as Node) ||
                  dx * dx + dy * dy <= radius * radius)
            )
          }
        }
        const pic = e.currentTarget.querySelector('canvas[data-mascot]')
        if (!pic) return
        const r = pic.getBoundingClientRect()
        pointer.current.x = (e.clientX - r.left) / r.width
        pointer.current.y = (e.clientY - r.top) / r.height
        pointer.current.at = performance.now()
      }}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      className={cn(
        'group/card relative gap-0 overflow-hidden py-0 transition-colors hover:border-foreground/20',
        row && 'flex-row',
        row &&
          'items-center gap-3 p-3 [&_.agent-artwork]:size-16 [&_.agent-artwork]:min-h-0 [&_.agent-artwork]:self-center [&_.agent-artwork]:rounded-xl'
      )}
    >
      {marker && claw.primary && !editor && (
        <span
          key={marker}
          className='primary-marker'
          data-marker={marker}
          role='img'
          aria-label={claw.label + ' is your primary agent'}
          title='Primary agent'
        >
          {marker === 'Bookmark' ? (
            <Bookmark aria-hidden size={18} fill='currentColor' />
          ) : marker === 'Crown' ? (
            <Crown aria-hidden size={14} />
          ) : (
            <>
              <Star aria-hidden size={10} fill='currentColor' />
              Primary
            </>
          )}
        </span>
      )}
      <CardPicture
        illustration={illustration}
        claw={claw}
        picture={picture}
        row={row}
        tall={layout === 'feature'}
        hover={!updating && !broken && !off && (hover || menuOpen || selected)}
        pointer={pointer}
      >
        {updating && (
          <span className='update-orbit' aria-hidden>
            {[0, 1, 2].map((lane) => (
              <span key={lane}>
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <i key={i} style={{ '--index': i } as React.CSSProperties} />
                ))}
              </span>
            ))}
          </span>
        )}
        {broken ? (
          <span aria-hidden className='offline-rain'>
            {streams.slice(0, streamCount)}
          </span>
        ) : (
          connection === 'paused' && (
            <span aria-hidden className='offline-fragments'>
              {fragments.slice(0, brickCount)}
            </span>
          )
        )}
        {!row && !details && openButton}
        {/* The more menu at the top right. */}
        {!row && (
          <div className='pointer-events-none absolute inset-0 [&>span]:pointer-events-auto'>
            {actions}
          </div>
        )}
      </CardPicture>
      {row && details && (
        <GalleryLight>
          <span className='gallery-beat' />
          <span className='gallery-breath' />
          <span className='gallery-halo' />
        </GalleryLight>
      )}
      <div
        className={
          row
            ? 'flex min-w-0 flex-1 flex-wrap items-center justify-between gap-1'
            : 'flex flex-1 flex-col p-5'
        }
      >
        <div className={cn('min-w-0', row ? 'flex-1 basis-20' : 'flex-1')}>
          <div className='flex w-full min-w-0 items-center gap-3'>
            {editor || (
              <h3
                className={cn(
                  'min-w-0 truncate leading-tight font-normal text-strong',
                  nameSize
                )}
              >
                {claw.label}
              </h3>
            )}
            {!marker && claw.primary && !editor && (
              <Star
                role='img'
                aria-label={claw.label + ' is your primary agent'}
                className='size-3.5 shrink-0 fill-primary text-primary'
              />
            )}
          </div>
          {claw.nameUpdate?.state === 'pending' && (
            <p
              className='mt-1 flex items-center gap-1.5 text-xs text-muted-foreground'
              role='status'
            >
              <LoaderCircle
                aria-hidden
                className='size-3 shrink-0 motion-safe:animate-spin'
              />
              <span className='truncate'>
                Saving “{claw.nameUpdate.target}”
              </span>
            </p>
          )}
        </div>
        <div
          className={cn(
            'flex max-w-full flex-wrap items-center gap-1',
            row ? 'gap-0 sm:gap-1' : 'mt-3'
          )}
        >
          {!editor && (details || placement) && (
            <AgentLocation claw={claw} placement={placement} />
          )}
          {metadata}
          {(row || details) && openButton}
          {row && (
            <MenuState.Provider value={setMenuOpen}>
              {actions}
            </MenuState.Provider>
          )}
        </div>
      </div>
    </Card>
  )
}

const healthLabel = {
  ok: 'Online',
  unknown: 'Status unknown',
  down: 'Offline',
  off: 'Off',
} as const

export function StatusIcon({ claw }: { claw: Claw }) {
  const detail = claw.version ? `Version ${claw.version}` : undefined
  const archive = claw.archive
  if (archive && archive !== 'available') {
    const blocked = archive.endsWith('-blocked')
    const Icon = blocked
      ? CircleAlert
      : archive === 'archived'
        ? Archive
        : LoaderCircle
    return (
      <MetadataIcon
        label={archiveLabel[archive]}
        detail={detail}
        className={
          blocked
            ? 'text-destructive'
            : archive === 'archived'
              ? undefined
              : 'text-warn'
        }
      >
        <Icon
          aria-hidden
          className={
            Icon === LoaderCircle ? 'motion-safe:animate-spin' : undefined
          }
        />
      </MetadataIcon>
    )
  }
  const state =
    claw.status === 'online'
      ? 'ok'
      : claw.status === 'offline'
        ? 'down'
        : lastState(claw)
  const notice = agentNotice(claw)
  if (notice) {
    const Icon = notice === 'Status unknown' ? CircleHelp : CircleAlert
    return (
      <Dialog>
        <DialogTrigger asChild>
          <Button
            variant='ghost'
            size='icon'
            className={cn(
              'size-8 any-pointer-coarse:size-11',
              state === 'down' ? 'text-destructive' : 'text-warn'
            )}
            aria-label={`Open notification for ${claw.label}: ${notice}`}
            title={notice}
          >
            <Icon aria-hidden />
          </Button>
        </DialogTrigger>
        <AgentNoticeContent agent={claw} />
      </Dialog>
    )
  }
  return (
    <AgentStatus label={healthLabel[state]} detail={detail} state={state} />
  )
}

// A small tag for Home, as Blacksmith's "Peak" and "Coming soon" tags.
// On the poster card each action sits in a top corner of the picture.
export function Corner({
  split,
  at,
  children,
}: {
  split: boolean
  at: string
  children: React.ReactNode
}) {
  return split ? (
    <span className={cn('absolute top-4 z-[2]', revealOnCard, at)}>
      {children}
    </span>
  ) : (
    <span className='relative z-[2]'>{children}</span>
  )
}

function useBoxEligibility(claw: Claw) {
  const { data: me } = useMe()
  const owner =
    Boolean(claw.account) &&
    me?.accounts?.some((a) => a.id === claw.account && a.role === 'owner')
  // Delete box shows only while the delete is open and the box has no ask.
  const removal = useBoxRemoval(claw.name, Boolean(owner))
  const active = !claw.archive || claw.archive === 'available'
  const canDelete =
    owner && active && removal.isSuccess && removal.data === null
  return { me, owner, removal, active, canDelete }
}
export function DeleteBoxAction({ claw }: { claw: Claw }) {
  const { canDelete } = useBoxEligibility(claw)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (!canDelete) return null
  return (
    <>
      <Button
        ref={trigger}
        variant='outline'
        className='w-full border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive'
        onClick={() => setOpen(true)}
      >
        <Trash2 />
        Delete box
      </Button>
      <DeleteBox
        claw={claw}
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          trigger.current?.focus()
        }}
      />
    </>
  )
}

function ClawActions({
  profileShortcut,
  claw,
  split,
  menuButton,
  renamePending,
  onRename,
}: {
  claw: Claw
  split: boolean
  menuButton: RefObject<HTMLButtonElement | null>
  renamePending: boolean
  profileShortcut?: () => void
  onRename?: () => void
}) {
  const { me, owner, removal, active, canDelete } = useBoxEligibility(claw)
  const localPrimary = useLocalPrimary(claw.account)
  const pinned = claw.primary === true
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: async () => {
      if (!claw.account || pinned) throw Error()
      if (!demo) {
        const saved = await sendJson<{ agent: string }>(
          'PUT',
          '/api/accounts/' + claw.account + '/primary-agent',
          { agent: claw.name }
        )
        if (saved.agent !== claw.name) throw Error()
      }
      await client.cancelQueries({ queryKey: ['claws'] })
      client.setQueryData<Claw[]>(['claws'], (rows) =>
        rows?.map((c) =>
          c.account === claw.account
            ? { ...c, primary: c.name === claw.name }
            : c
        )
      )
    },
    onError: () => toast.error('Could not save your Home preference.'),
    onSuccess: () => {
      if (localPrimary.id) localPrimary.choose(null)
      toast.success(claw.label + ' is now your primary agent.')
    },
  })
  // Resize box shows only when a bigger size is on sale and no resize or
  // delete of the box is open.
  const resizes = useBoxResizes(claw.name, Boolean(owner))
  const sizes = resizes.data?.sizes ?? []
  const openResize =
    resizes.data?.resize && resizes.data.resize.state !== 'resized'
  const canResize = canDelete && sizes.length > 0 && !openResize
  const navigate = useNavigate()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [resizeOpen, setResizeOpen] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [cancelArchiveOpen, setCancelArchiveOpen] = useState(false)
  const renameSelected = useRef(false)
  const archiveAction =
    owner &&
    claw.archive &&
    !removal.data &&
    !openResize &&
    claw.archive !== 'archiving' &&
    claw.archive !== 'unarchiving' &&
    claw.archive !== 'archive-cancelling' &&
    claw.archive !== 'archive-cancel-blocked'
  const unarchive =
    claw.archive === 'archived' || claw.archive === 'restore-blocked'
  const canCancelArchive =
    owner &&
    (claw.archive === 'archiving' ||
      claw.archive === 'archive-blocked' ||
      claw.archive === 'archive-cancel-blocked')
  const canPin = me?.uid && claw.account && active
  const otherActions = canResize || archiveAction || canCancelArchive
  if (profileShortcut && !canPin && !otherActions) return null
  const backToMenu = (e: Event) => {
    e.preventDefault()
    menuButton.current?.focus()
  }
  return (
    <>
      <Corner split={split} at='end-4'>
        <AgentMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={menuButton}
              variant='outline'
              size='icon'
              className={cn(artworkControl, profileShortcut && 'gallery-menu')}
              aria-label={`More for ${claw.label}`}
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <AgentMenuContent
            onCloseAutoFocus={(e) => {
              if (renameSelected.current) {
                renameSelected.current = false
                e.preventDefault()
                const trigger = menuButton.current
                const doc = trigger?.ownerDocument
                // The menu can animate out. Respect focus if the user moved on.
                if (
                  doc &&
                  (doc.activeElement === doc.body ||
                    doc.activeElement === trigger)
                )
                  onRename?.()
                return
              }
              if (deleteOpen || resizeOpen || archiveOpen || cancelArchiveOpen)
                e.preventDefault()
            }}
          >
            {/* View backups and Update OpenClaw are off the menu for now
                (24 Nov 2026); their routes stay. */}
            <AgentMenuItems
              pin={canPin ? () => save.mutate() : undefined}
              pinned={pinned}
              pending={save.isPending}
              more={!profileShortcut || !!otherActions}
            />
            {!profileShortcut && onRename && (
              <DropdownMenuItem
                disabled={renamePending}
                onSelect={() => {
                  renameSelected.current = true
                }}
              >
                <Pencil /> Rename
              </DropdownMenuItem>
            )}
            {!profileShortcut && (
              <DropdownMenuItem
                onSelect={() =>
                  void navigate({
                    to: '/support',
                    search: {
                      account: claw.account ?? undefined,
                      compose: true,
                      agent: claw.name,
                    },
                  })
                }
              >
                <LifeBuoy /> Support
              </DropdownMenuItem>
            )}
            {canResize && (
              <DropdownMenuItem onSelect={() => setResizeOpen(true)}>
                <Maximize2 /> Resize
              </DropdownMenuItem>
            )}
            {archiveAction && (
              <DropdownMenuItem onSelect={() => setArchiveOpen(true)}>
                {unarchive ? <ArchiveRestore /> : <Archive />}
                {unarchive ? 'Unarchive' : 'Archive'}
              </DropdownMenuItem>
            )}
            {canCancelArchive && (
              <DropdownMenuItem
                aria-label='Cancel archive'
                onSelect={() => setCancelArchiveOpen(true)}
              >
                <Undo2 /> Cancel
              </DropdownMenuItem>
            )}
            {!profileShortcut && canDelete && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant='destructive'
                  onSelect={() => setDeleteOpen(true)}
                >
                  <Trash2 /> Delete
                </DropdownMenuItem>
              </>
            )}
          </AgentMenuContent>
        </AgentMenu>
      </Corner>
      {canResize && (
        <ResizeBox
          claw={claw}
          sizes={sizes}
          open={resizeOpen}
          onOpenChange={setResizeOpen}
          onCloseAutoFocus={backToMenu}
        />
      )}
      {archiveOpen && (
        <ArchiveBox
          claw={claw}
          open={archiveOpen}
          onOpenChange={setArchiveOpen}
          onCloseAutoFocus={backToMenu}
        />
      )}
      {cancelArchiveOpen && (
        <ArchiveBox
          claw={claw}
          cancelling
          open={cancelArchiveOpen}
          onOpenChange={setCancelArchiveOpen}
          onCloseAutoFocus={backToMenu}
        />
      )}
      {!profileShortcut && owner && (
        <DeleteBox
          claw={claw}
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          onCloseAutoFocus={backToMenu}
        />
      )}
    </>
  )
}
