import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Bot } from 'lucide-react'
import { lastState, lineColor } from '@/lib/agent-status'
import { type Claw, useClaws } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useSidebar } from '@/components/ui/sidebar'

// The live box at the foot of the sidebar, as the Blacksmith console's
// vCPU box: how many agents are online now, in Arcforge Petch, and one
// honest status line under it. The rail shows the number only.
export function SidebarLive() {
  const { state, isMobile } = useSidebar()
  const { data: claws, isError } = useClaws()
  const total = claws?.length ?? 0
  const online = claws?.filter((c) => c.status === 'online').length ?? 0
  // An agent with no status has not reported one: it is not offline.
  const known = claws?.filter((c) => c.status).length ?? 0
  const down = known - online
  const shown = known ? String(online) : '–'
  const docked = state === 'collapsed' && !isMobile
  const ok = !isError && total > 0 && online === total
  const line =
    isError || (total > 0 && known === 0)
      ? 'Status unknown'
      : total === 0
        ? 'No agents yet'
        : down === 0
          ? known === total
            ? 'All agents online'
            : total - known + ' unreported'
          : `${down} ${down === 1 ? 'agent' : 'agents'} offline`

  const panel = <LivePanel {...{ claws, shown, ok, line, docked }} />

  if (isMobile) return panel

  // Both desktop states reserve the same space. Keep the text at its final
  // width while the sidebar animates so it cannot wrap and push links up.
  return (
    <div className='flex h-22 shrink-0 flex-col justify-center'>
      <RailLive expanded={!docked} {...{ shown, line, ok, claws }} />
    </div>
  )
}

// Keep the existing icon stack in place and reveal its labels beside it.
function RailLive({
  expanded,
  shown,
  line,
  ok,
  claws,
}: {
  expanded: boolean
  shown: string
  line: string
  ok: boolean
  claws: Claw[] | undefined
}) {
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const hide = () => {
    clearTimeout(timer.current)
    setOpen(false)
  }
  const enter = (event: PointerEvent) => {
    if (expanded || event.pointerType !== 'mouse') return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(true), 150)
  }
  return (
    <div
      className='relative isolate w-8'
      onPointerEnter={enter}
      onPointerLeave={hide}
      onPointerCancel={hide}
      onBlur={(event) => {
        if (!event.currentTarget.matches(':hover')) hide()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') hide()
      }}
    >
      <div
        role='status'
        tabIndex={0}
        onFocus={(e) => {
          if (!expanded && e.currentTarget.matches(':focus-visible'))
            setOpen(true)
        }}
        data-state={expanded || open ? 'open' : 'closed'}
        aria-label={`${shown} ${shown === '1' ? 'agent' : 'agents'} online. ${line}.`}
        className='relative z-10 flex w-8 flex-col items-center gap-1 rounded-md py-2 text-muted-foreground outline-hidden transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[state=open]:hover:bg-transparent'
      >
        <Bot className='size-4' />
        <span className='font-number text-xl leading-none font-medium text-strong tabular-nums'>
          {shown}
        </span>
        <span
          className={`mt-1 size-1.5 rounded-full ${ok ? 'bg-ok' : 'bg-warn'}`}
        />
      </div>
      <div
        role={open && !expanded ? 'tooltip' : undefined}
        aria-label={open && !expanded ? 'Agent status' : undefined}
        aria-hidden={expanded || !open}
        className={cn(
          'absolute inset-y-0 start-0 flex w-48 flex-col justify-center gap-1 rounded-lg bg-sidebar ps-10 pe-3 text-xs whitespace-nowrap text-muted-foreground motion-safe:transition-[clip-path] motion-safe:duration-200',
          open && !expanded
            ? 'inset-ring inset-ring-sidebar-border'
            : 'pointer-events-none'
        )}
        style={{
          clipPath:
            expanded || open
              ? 'inset(0 round .5rem)'
              : 'inset(0 100% 0 0 round .5rem)',
        }}
      >
        <span className='flex h-4 items-center font-medium text-strong'>
          Agents online
        </span>
        <span aria-hidden className='flex h-5 items-center gap-0.5'>
          {claws?.map((c) => (
            <span
              key={c.name}
              className={cn(
                'h-1 min-w-0 flex-1 rounded-full',
                lineColor[lastState(c)]
              )}
            />
          ))}
        </span>
        <span className='mt-1 flex h-1.5 items-center'>{line}</span>
      </div>
    </div>
  )
}

// The overall status: green with a quiet pulse when every agent is online,
// else amber and still.
function StatusDot({ ok, className }: { ok: boolean; className?: string }) {
  return (
    <span
      className={cn(
        'relative size-1.5 shrink-0 rounded-full',
        ok ? 'status-pulse bg-ok text-ok' : 'bg-warn',
        className
      )}
    />
  )
}

function LivePanel({
  claws,
  shown,
  ok,
  line,
  docked,
}: {
  claws: Claw[] | undefined
  shown: string
  ok: boolean
  line: string
  docked: boolean
}) {
  return (
    <div className='flex flex-col gap-2'>
      <div
        className={cn(
          'border-sidebar-border',
          docked ? 'border-b pb-2' : 'rounded-md border px-3 py-2.5'
        )}
      >
        <div className='flex items-center justify-between'>
          <span className='text-[10.5px] font-medium tracking-[0.09em] text-muted-foreground uppercase'>
            Agents online
          </span>
          <span className='flex items-center gap-1.5'>
            <span className='font-number text-3xl leading-none font-medium text-strong tabular-nums'>
              {shown}
            </span>
            <Bot className='size-4 text-muted-foreground' />
          </span>
        </div>
        {/* One segment per agent, coloured by its latest check, so the
            line shows the whole fleet at a glance (24 Nov 2026). */}
        {claws && claws.length > 0 && (
          <div aria-hidden className='mt-2 flex h-[3px] gap-[2px] opacity-80'>
            {claws.map((c) => (
              <span
                key={c.name}
                className={cn('min-w-0 flex-1', lineColor[lastState(c)])}
              />
            ))}
          </div>
        )}
      </div>
      <div
        className={cn(
          'flex items-center gap-2 text-[10.5px] font-medium tracking-[0.08em] text-muted-foreground uppercase',
          !docked && 'px-1'
        )}
      >
        <StatusDot ok={ok} />
        {line}
      </div>
    </div>
  )
}
