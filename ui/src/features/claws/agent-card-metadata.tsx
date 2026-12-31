import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react'
import {
  Check,
  CircleAlert,
  CircleHelp,
  CircleMinus,
  LoaderCircle,
  CirclePause,
  Cloud,
  Copy,
  Monitor,
  Link2,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { shareableAgentUrl } from './agent-link'
import { localProfileUrl } from './local-primary'

function CardTooltip({
  children,
  content,
  summary,
  className,
  onAction,
  previewOnTouch = true,
}: {
  children: ReactElement
  summary: string
  content: ReactNode | ((touchPreview: boolean) => ReactNode)
  className?: string
  previewOnTouch?: boolean
  onAction?: () => void
}) {
  const [mode, setMode] = useState<'standard' | 'hover' | 'touch' | null>(null)
  const hovering = useRef(false)
  const press = useRef<{ mode: typeof mode; touch: boolean } | null>(null)
  const open = mode !== null
  return (
    <Tooltip
      delayDuration={650}
      open={open}
      onOpenChange={(shown) =>
        setMode(shown ? (hovering.current ? 'hover' : 'standard') : null)
      }
    >
      <TooltipTrigger
        asChild
        onPointerMove={(event) => {
          hovering.current = event.pointerType === 'mouse'
        }}
        onPointerLeave={() => {
          hovering.current = false
        }}
        onFocus={() => {
          hovering.current = false
          setMode((current) => (current === 'hover' ? 'standard' : current))
        }}
        onPointerDown={(event) => {
          const touch = event.pointerType === 'touch'
          press.current = { mode, touch }
          // Let the tap toggle the tooltip instead of dismissing it on press.
          if (touch) event.preventDefault()
        }}
        onClick={(event) => {
          const pointer = event.detail === 0 ? null : press.current
          press.current = null
          const priorMode = pointer ? pointer.mode : mode
          if (onAction) {
            if (!pointer?.touch || !previewOnTouch) {
              onAction()
              return
            }
            // Only a touch preview arms the next tap to copy.
            event.preventDefault()
            if (priorMode === 'touch') onAction()
            setMode(priorMode === 'touch' ? null : 'touch')
            return
          }
          event.preventDefault()
          setMode(
            priorMode === null || priorMode === 'hover' ? 'standard' : null
          )
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent className={className}>
        {mode === 'hover'
          ? summary
          : typeof content === 'function'
            ? content(mode === 'touch')
            : content}
      </TooltipContent>
    </Tooltip>
  )
}

export function MetadataIcon({
  label,
  detail,
  className,
  children,
}: {
  label: string
  detail?: string
  className?: string
  children: ReactNode
}) {
  return (
    <CardTooltip
      summary={label}
      content={
        <>
          {label}
          {detail && (
            <div className='mt-0.5 text-muted-foreground'>{detail}</div>
          )}
        </>
      }
    >
      <Button
        type='button'
        variant='ghost'
        size='icon'
        aria-label={detail ? `${label}. ${detail}` : label}
        className={cn(
          'size-8 cursor-default text-muted-foreground any-pointer-coarse:size-11',
          className
        )}
      >
        {children}
      </Button>
    </CardTooltip>
  )
}

export function AgentKind({ local = false }: { local?: boolean }) {
  const Icon = local ? Monitor : Cloud
  return (
    <MetadataIcon label={local ? 'Local agent' : 'Cloud agent'}>
      <Icon aria-hidden />
    </MetadataIcon>
  )
}

const statusSymbols = {
  updating: LoaderCircle,
  down: CircleMinus,
  paused: CirclePause,
  unknown: CircleHelp,
}

export function AgentStatus({
  label,
  detail,
  state,
}: {
  label: string
  detail?: string
  state: 'ok' | 'off' | keyof typeof statusSymbols
}) {
  if (state === 'ok' || state === 'off') {
    return (
      <MetadataIcon label={label} detail={detail}>
        <span
          aria-hidden
          className={cn(
            'size-2 rounded-full',
            state === 'ok' ? 'bg-ok' : 'border border-muted-foreground'
          )}
        />
      </MetadataIcon>
    )
  }
  const Icon = statusSymbols[state]
  return (
    <MetadataIcon
      label={label}
      detail={detail}
      className={state === 'down' ? 'text-destructive' : 'text-warn'}
    >
      <Icon aria-hidden />
    </MetadataIcon>
  )
}

export function CopyAgentUrl({
  url: value,
  local,
  label,
  showHost = false,
}: {
  url?: string
  local?: { account: string; id: string; accountName: string }
  label: string
  showHost?: boolean
}) {
  const [feedback, setFeedback] = useState<{ copied: boolean }>()
  useEffect(() => {
    if (!feedback) return
    const timeout = window.setTimeout(() => setFeedback(undefined), 1500)
    return () => window.clearTimeout(timeout)
  }, [feedback])

  const url = local
    ? localProfileUrl(local.account, local.id)
    : shareableAgentUrl(value ?? '')
  if (!url) return null
  const Icon = feedback ? (feedback.copied ? Check : CircleAlert) : Copy
  const message = feedback
    ? feedback.copied
      ? 'Link copied'
      : 'Could not copy link'
    : ''

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setFeedback({ copied: true })
    } catch {
      setFeedback({ copied: false })
    }
  }

  return (
    <>
      <CardTooltip
        summary={message || (local ? 'Copy link · ' + url : 'Copy link')}
        onAction={copy}
        previewOnTouch={!showHost}
        className='max-w-[min(24rem,calc(100vw-2rem))] text-start wrap-anywhere'
        content={(touchPreview) => (
          <>
            <div>
              {touchPreview ? 'Tap again to copy' : message || 'Copy link'}
            </div>
            <div className='mt-0.5 text-muted-foreground'>{url}</div>
          </>
        )}
      >
        <Button
          type='button'
          size='icon'
          variant='ghost'
          aria-label={`Copy URL for ${label}`}
          className={
            showHost
              ? 'group/address h-7 w-auto max-w-full cursor-pointer gap-1.5 rounded-full px-2 text-xs font-normal text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:bg-foreground/5 any-pointer-coarse:h-10 [&_svg]:size-3.5'
              : 'size-8 cursor-pointer text-muted-foreground any-pointer-coarse:size-11'
          }
        >
          {showHost && !feedback && (
            <Link2
              className='group-hover/address:hidden group-focus-visible/address:hidden'
              aria-hidden
            />
          )}
          <Icon
            aria-hidden
            className={cn(
              showHost &&
                !feedback &&
                'hidden group-hover/address:block group-focus-visible/address:block',
              feedback &&
                'motion-safe:animate-in motion-safe:duration-150 motion-safe:zoom-in-75',
              feedback && (feedback.copied ? 'text-ok' : 'text-destructive')
            )}
          />
          {showHost && (
            <span className='truncate'>
              {local
                ? local.accountName + ' / ' + label
                : url.split('://').pop()?.split(/[/?#]/)[0]}
            </span>
          )}
        </Button>
      </CardTooltip>
      <span className='sr-only' role='status'>
        {message}
      </span>
    </>
  )
}
