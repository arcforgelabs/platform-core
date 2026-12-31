import { useContext, useState, useRef, useEffect } from 'react'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { Server, ListFilter, LogOut, PanelLeft, Plug } from 'lucide-react'
import { useClaws, useMe } from '@/lib/api'
import { consolePreview } from '@/lib/console-preview'
import { usePhoneHeader } from '@/hooks/use-mobile'
import { useSidebar } from '@/components/ui/sidebar'
import { CustomizeNav } from '@/features/customize/local-workspace'
import { GatewayContext } from '@/features/gateways/context'
import { accountFeatures } from '@/features/settings/components/account-features'
import { Requests } from '@/features/support'
import { NewRequest } from '@/features/support/new-request'
import { ActivityRoster } from '@/features/team/activity-roster'
import { QueryView } from '../page'
import { Button } from '../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { sidebarData, sectionOf } from './data/sidebar-data'
import { PilotInbox } from './pilot-inbox'
import { useSectionPanel, SectionPanelContext } from './section-panel'
import { SectionPanelFrame } from './section-panel-frame'
import { SignOutDialog } from './sign-out-dialog'
import { useOrganisation } from './use-organisation'

function SystemsPreview({ close }: { close: () => void }) {
  const { active } = useOrganisation()
  const agents = useClaws()
  const devices = new Map<string, string[]>()
  for (const agent of agents.data ?? []) {
    const id = agent.computerId ?? agent.name
    devices.set(id, [...(devices.get(id) ?? []), agent.label])
  }
  return (
    <QueryView query={agents} what='Devices'>
      {() => (
        <>
          {Array.from(devices, ([id, names]) => (
            <Link
              key={id}
              to='/systems'
              search={{ account: active?.id, device: id }}
              onClick={close}
              className='flex items-center gap-2 rounded-lg p-2 text-sm hover:bg-sidebar-accent'
            >
              <Server className='size-4 shrink-0' />
              <span className='truncate'>
                {id}
                <span className='block truncate text-xs text-muted-foreground'>
                  {names.join(', ')}
                </span>
              </span>
            </Link>
          ))}
          {!devices.size && (
            <Link to='/systems' onClick={close} className='p-2 text-sm'>
              View systems
            </Link>
          )}
        </>
      )}
    </QueryView>
  )
}
function SignOut() {
  const [open, setOpen] = useState(false)
  const { data: me } = useMe()
  return (
    <>
      <button
        type='button'
        className='flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-sm text-sidebar-foreground hover:bg-sidebar-accent'
        onClick={() => setOpen(true)}
      >
        <LogOut className='size-4' />
        Log out
      </button>
      <SignOutDialog
        open={open}
        onOpenChange={setOpen}
        who={me?.email || me?.name || ''}
      />
    </>
  )
}

const KEY = 'section-panel'

function useSection() {
  const pathname = useLocation({ select: (l) => l.pathname })
  const staff = useMe().data?.staff
  const section = sectionOf(pathname)
  return section?.staffOnly && !staff ? undefined : section
}

function readOpen() {
  try {
    return localStorage.getItem(KEY) !== 'closed'
  } catch {
    return true
  }
}

// A small icon button with a tooltip, for the panel head.
function HeadButton({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant='ghost'
          size='icon'
          data-panel-focus
          className='size-8 text-muted-foreground'
          onClick={onClick}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side='bottom'>{label}</TooltipContent>
    </Tooltip>
  )
}

export function SectionPanelProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const [deviceSlot, setDeviceSlot] = useState<HTMLDivElement | null>(null)
  const current = useSection()
  const navigate = useNavigate()
  const { isMobile } = useSidebar()
  const [open, setOpenState] = useState(readOpen)
  const [peeked, setPeeked] = useState<typeof current>()
  if (isMobile && peeked) setPeeked(undefined)
  const preview = !isMobile && !!peeked
  const section = preview ? peeked : current
  const timer = useRef<number | undefined>(undefined)
  const trigger = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLElement | null>(null)
  const cancel = () => window.clearTimeout(timer.current)
  const close = () => {
    cancel()
    setPeeked(undefined)
  }
  const leave = () => {
    cancel()
    timer.current = window.setTimeout(() => {
      if (
        !panel.current?.contains(document.activeElement) ||
        !document.activeElement?.matches(':focus-visible')
      )
        setPeeked(undefined)
    }, 130)
  }
  const peek = (
    element: HTMLElement,
    target: NonNullable<typeof current>,
    focus = false
  ) => {
    if (open) return
    trigger.current = element
    cancel()
    if (!focus && !preview) {
      timer.current = window.setTimeout(() => setPeeked(target), 300)
      return
    }
    setPeeked(target)
    if (focus)
      requestAnimationFrame(() =>
        panel.current
          ?.querySelector<HTMLElement>('a, [data-panel-focus]')
          ?.focus()
      )
  }
  useEffect(() => {
    if (!preview) return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        cancel()
        setPeeked(undefined)
        trigger.current?.focus()
      }
    }
    function outside(e: Event) {
      if (
        e.target instanceof Node &&
        !panel.current?.contains(e.target) &&
        !trigger.current?.contains(e.target)
      )
        setPeeked(undefined)
    }
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('keydown', escape)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [preview])
  useEffect(() => () => window.clearTimeout(timer.current), [isMobile])
  const setOpen = (v: boolean) => {
    close()
    if (v && preview && section !== current && section)
      void navigate({ to: section.items[0]?.url ?? section.paths[0] })
    setOpenState(v)
    try {
      localStorage.setItem(KEY, v ? 'open' : 'closed')
    } catch {
      /* The choice is a convenience only. */
    }
  }
  return (
    <SectionPanelContext.Provider
      value={{
        deviceSlot,
        setDeviceSlot,
        section,
        open,
        setOpen,
        preview,
        peek,
        leave,
        cancel,
        close,
        panel,
      }}
    >
      {children}
    </SectionPanelContext.Provider>
  )
}

export function SectionSidebar({ drawer = false }: { drawer?: boolean } = {}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const { active } = useOrganisation()
  const gateway = useContext(GatewayContext)
  const { pathname, search } = useLocation()
  const me = useMe().data
  const staff = me?.staff
  const [filterAccount, setFilterAccount] = useState<string>()
  const { setDeviceSlot, section, open, setOpen, preview, close } =
    useSectionPanel()
  if (isMobile !== drawer || (!drawer && (!section || (!open && !preview))))
    return null
  const systems = section?.title === 'Systems'
  const customize = section?.title === 'Customize'
  const inventory =
    consolePreview ||
    (!!active &&
      (active.id === me?.inventoryAccount ||
        me?.inventoryAccounts?.includes(active.id))) ||
    (!!gateway?.customize && !gateway.denied && !gateway.unavailable)
  const support = section?.title === 'Support'
  const title = support ? 'Requests' : (section?.title ?? 'Pages')
  const Tag = support ? 'aside' : 'nav'
  const items =
    section?.items ??
    sidebarData.navGroups.flatMap((group) =>
      group.items.flatMap((item) =>
        item.url && !item.menu && (!item.staffOnly || staff) ? [item] : []
      )
    )
  function select() {
    close()
    if (drawer) setOpenMobile(false)
  }
  const header = (filter?: React.ReactNode) => (
    <div className='flex h-11 shrink-0 items-center gap-0.5 ps-2'>
      <h2 className='me-auto text-sm font-semibold whitespace-nowrap text-strong'>
        {title}
      </h2>
      {title === 'People' &&
        active &&
        accountFeatures(me, active.id)?.activity && (
          <Button
            variant='ghost'
            size='icon'
            className='size-8 text-muted-foreground aria-expanded:bg-accent'
            aria-label='Filter members'
            aria-expanded={filterAccount === active.id}
            onClick={() =>
              setFilterAccount(
                filterAccount === active.id ? undefined : active.id
              )
            }
          >
            <ListFilter aria-hidden className='size-4' />
          </Button>
        )}
      {filter}
      {!drawer && (
        <HeadButton
          label={
            support
              ? open
                ? 'Collapse support sidebar'
                : 'Pin support sidebar'
              : `${open ? 'Hide' : 'Pin'} ${title}`
          }
          onClick={() => setOpen(!open)}
        >
          <PanelLeft />
        </HeadButton>
      )}
      {support && (
        <NewRequest
          account={active?.id}
          composing={
            pathname === '/support' && 'compose' in search && !!search.compose
          }
          onSelect={select}
        />
      )}
    </div>
  )
  return (
    <SectionPanelFrame
      wide={customize && inventory}
      as={Tag}
      title={title}
      drawer={drawer}
    >
      {systems && pathname === '/systems' && !drawer ? (
        <div className='min-w-0' ref={setDeviceSlot}>
          <div className='hidden only:block'>{header()}</div>
        </div>
      ) : (
        (!support || !active) && header()
      )}
      {systems && (pathname !== '/systems' || drawer) && (
        <SystemsPreview close={select} />
      )}
      {customize &&
        (inventory ? (
          <CustomizeNav close={select} readOnly={!consolePreview} />
        ) : (
          <Link
            to='/customize'
            onClick={select}
            className='flex h-9 items-center gap-2 rounded-lg px-2 text-sm hover:bg-muted'
          >
            <Plug size={16} />
            Overview
          </Link>
        ))}
      {support && active && (
        <Requests
          header={header}
          key={active.id}
          account={active.id}
          ticket={
            pathname === '/support' &&
            'ticket' in search &&
            typeof search.ticket === 'string'
              ? search.ticket
              : undefined
          }
          onSelect={select}
        />
      )}
      {items.map((item) => (
        <SectionLink
          key={item.url as string}
          onClick={select}
          to={item.url}
          account={active?.id}
          className='flex h-9 shrink-0 items-center gap-2 rounded-md px-2 text-sm text-sidebar-foreground outline-hidden hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-strong [&>svg]:size-4 [&>svg]:shrink-0'
        >
          {item.icon && <item.icon />}
          {item.title}
        </SectionLink>
      ))}
      {section?.title === 'People' && active && (
        <ActivityRoster
          filtering={filterAccount === active.id}
          key={active.id + String(filterAccount === active.id)}
          account={active.id}
          onSelect={select}
        />
      )}
      {drawer && <PilotInbox />}
      {section?.title === 'Settings' && <SignOut />}
    </SectionPanelFrame>
  )
}

function SectionLink({
  to,
  account,
  ...props
}: {
  to?: string
  account?: string
  children: React.ReactNode
  className: string
  onClick?: () => void
}) {
  const profile = useLocation({
    select: (l) =>
      l.pathname === '/activity' && 'person' in l.search && !!l.search.person,
  })
  const activeOptions = { exact: true, includeSearch: false }
  if (to === '/activity' || to === '/team')
    return (
      <Link
        {...props}
        to={to}
        search={{ account }}
        activeOptions={activeOptions}
        activeProps={profile ? { 'aria-current': false } : undefined}
      />
    )
  return <Link {...props} to={to} activeOptions={activeOptions} />
}

export function SectionTabs() {
  const section = useSection()
  const phone = usePhoneHeader()
  const { active } = useOrganisation()
  if (!phone || !section?.items.length) return null
  return (
    <nav
      aria-label={section.title}
      className={
        section.title === 'People'
          ? 'mb-4 grid grid-cols-2 border-b'
          : 'mb-3 flex flex-wrap items-center gap-1'
      }
    >
      {section.items.map((item) => (
        <SectionLink
          key={item.url as string}
          to={item.url}
          account={active?.id}
          className={
            section.title === 'People'
              ? 'flex h-11 items-center justify-center gap-2 border-b-2 border-transparent text-sm font-medium text-muted-foreground focus-visible:ring-2 focus-visible:ring-inset aria-[current=page]:border-primary aria-[current=page]:text-strong'
              : 'rounded-full border px-3 py-1 text-sm whitespace-nowrap text-muted-foreground aria-[current=page]:border-strong/30 aria-[current=page]:text-strong'
          }
        >
          {section.title === 'People' && item.icon && (
            <item.icon aria-hidden className='size-4' />
          )}
          {item.title}
        </SectionLink>
      ))}
      {section.title === 'Settings' && <SignOut />}
    </nav>
  )
}
