import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, Ellipsis, Pin, Settings2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@/components/ui/popover'
import {
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { useSectionPanel } from './section-panel'
import type { NavItem, NavLink } from './types'

function readPins(key: string | undefined, defaults: string[]) {
  try {
    const saved: unknown =
      key && JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(saved))
      return [
        ...new Set(
          saved.filter(
            (id): id is string =>
              typeof id === 'string' && defaults.includes(id)
          )
        ),
      ]
  } catch {
    /* Private browsing may disable storage. */
  }
  return defaults
}

export function SidebarPages({
  items,
  viewer,
  active,
  renderPage,
}: {
  items: NavItem[]
  viewer?: string
  active: (item: NavItem) => boolean
  renderPage: (item: NavItem) => ReactNode
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const panel = useSectionPanel()
  const links = items.filter((i): i is NavLink => !!i.url && !i.menu)
  const fixed = links.filter(
    (item) => item.url === '/' || item.url === '/agents'
  )
  const pages = links.filter((item) => !fixed.includes(item))
  const defaults = pages.map((p) => p.title)
  const storageKey = viewer ? 'sidebar-pages:' + viewer : undefined
  const [pins, setPins] = useState(() => readPins(storageKey, defaults))
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const pinned = pins.flatMap((id) => pages.filter((p) => p.title === id))
  const moreActive = pages.some((p) => active(p) && !pins.includes(p.title))
  function save(next: string[]) {
    setPins(next)
    try {
      if (storageKey) localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      /* Keep the in-memory order. */
    }
  }
  function move(id: string, to: number) {
    const next = pins.filter((key) => key !== id)
    next.splice(to, 0, id)
    save(next)
  }
  const sorted = editing
    ? [...pinned, ...pages.filter((p) => !pins.includes(p.title))]
    : [...pages].sort((a, b) => a.title.localeCompare(b.title))
  return (
    <>
      {fixed.filter((item) => !isMobile || item.url !== '/').map(renderPage)}
      {pinned.map(renderPage)}
      {items.filter((i) => !i.url || i.menu).map(renderPage)}
      <SidebarMenuItem>
        <Popover
          open={open}
          onOpenChange={(v) => {
            setOpen(v)
            if (!v) setEditing(false)
          }}
        >
          <PopoverTrigger asChild>
            <SidebarMenuButton
              tooltip='Pages'
              aria-label='Pages'
              isActive={open || moreActive}
            >
              <Ellipsis />
              <span>More</span>
            </SidebarMenuButton>
          </PopoverTrigger>
          <PopoverContent
            aria-label='Pages'
            side={isMobile ? 'bottom' : 'right'}
            align={isMobile ? 'start' : 'center'}
            sideOffset={8}
            collisionPadding={10}
            className='max-h-[min(72dvh,560px)] w-[260px] max-w-[calc(100vw-20px)] overflow-y-auto rounded-xl p-1.5'
          >
            <nav aria-label='Pages' className='space-y-0.5'>
              {sorted.map((item) => {
                const id = item.title,
                  index = pins.indexOf(id),
                  on = index >= 0
                const Icon = item.icon
                return (
                  <div
                    key={id}
                    className={cn(
                      'group/page flex items-center rounded-md text-sm focus-within:bg-accent hover:bg-accent',
                      active(item) && 'bg-accent text-strong'
                    )}
                    draggable={editing && on}
                    onDragStart={(e) =>
                      e.dataTransfer.setData('application/x-sidebar-page', id)
                    }
                    onDragOver={(e) => {
                      if (editing && on) e.preventDefault()
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      const source = e.dataTransfer.getData(
                        'application/x-sidebar-page'
                      )
                      if (editing && on && pins.includes(source))
                        move(source, index)
                    }}
                  >
                    <Link
                      to={item.url}
                      onClick={(event) => {
                        if (
                          !isMobile &&
                          active(item) &&
                          item.url === '/support' &&
                          !panel.open &&
                          !event.metaKey &&
                          !event.ctrlKey &&
                          !event.shiftKey &&
                          !event.altKey
                        ) {
                          event.preventDefault()
                          panel.setOpen(true)
                        }
                        setOpen(false)
                        setEditing(false)
                        setOpenMobile(false)
                      }}
                      className='flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 pointer-coarse:min-h-10'
                      aria-current={active(item) ? 'page' : undefined}
                    >
                      {Icon && (
                        <Icon
                          className='size-[15px] shrink-0 text-muted-foreground'
                          strokeWidth={1.75}
                        />
                      )}
                      <span className='truncate'>{id}</span>
                    </Link>
                    {editing && on && (
                      <>
                        <button
                          aria-label={'Move ' + id + ' up'}
                          disabled={index === 0}
                          className='grid size-7 place-items-center rounded-md hover:bg-background disabled:opacity-25 pointer-coarse:size-9'
                          onClick={() => move(id, index - 1)}
                        >
                          <ArrowUp className='size-3.5' />
                        </button>
                        <button
                          aria-label={'Move ' + id + ' down'}
                          disabled={index === pins.length - 1}
                          className='grid size-7 place-items-center rounded-md hover:bg-background disabled:opacity-25 pointer-coarse:size-9'
                          onClick={() => move(id, index + 1)}
                        >
                          <ArrowDown className='size-3.5' />
                        </button>
                      </>
                    )}
                    <button
                      type='button'
                      aria-label={(on ? 'Unpin ' : 'Pin ') + id}
                      title={on ? 'Unpin from sidebar' : 'Pin to sidebar'}
                      className={cn(
                        'grid size-7 place-items-center rounded-md text-muted-foreground group-hover/page:opacity-100 hover:text-strong focus-visible:opacity-100 pointer-coarse:size-9 pointer-coarse:opacity-100',
                        !on && !editing && 'opacity-0'
                      )}
                      onClick={() =>
                        save(
                          on ? pins.filter((key) => key !== id) : [...pins, id]
                        )
                      }
                    >
                      <Pin className={cn('size-3.5', on && 'fill-current')} />
                    </button>
                  </div>
                )
              })}
            </nav>
            <div className='mt-1 flex items-center justify-between border-t pt-1'>
              <button
                className='flex min-h-8 flex-1 items-center gap-2 rounded-md px-2 text-sm hover:bg-accent pointer-coarse:min-h-10'
                onClick={() => setEditing(!editing)}
              >
                <Settings2 className='size-4 text-muted-foreground' />
                {editing ? 'Done' : 'Customize sidebar'}
              </button>
              {editing && (
                <button
                  className='px-2 text-xs text-muted-foreground hover:text-strong'
                  onClick={() => save(defaults)}
                >
                  Reset
                </button>
              )}
            </div>
          </PopoverContent>
        </Popover>
      </SidebarMenuItem>
    </>
  )
}
