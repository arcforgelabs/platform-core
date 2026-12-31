import { useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Command } from 'cmdk'
import { Laptop, Moon, Search, Sun } from 'lucide-react'
import { useMe } from '@/lib/api'
import { useSearch } from '@/context/search-provider'
import { useTheme } from '@/context/theme-provider'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { sidebarData } from './layout/data/sidebar-data'

export function CommandMenu() {
  const { open, setOpen } = useSearch()
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className='block overflow-hidden rounded-xl border bg-card p-0 font-sans text-sm font-normal text-foreground shadow-2xl sm:max-w-xl'
      >
        <DialogTitle className='sr-only'>Search</DialogTitle>
        <Palette close={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  )
}

function Palette({ close }: { close: () => void }) {
  const navigate = useNavigate()
  const { setMode } = useTheme()
  const staff = useMe().data?.staff === true
  const [query, setQuery] = useState('')
  // Scrolling the selected result into view can move a different row under
  // the cursor. Keep the keyboard in control until the pointer really moves.
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const keyboard = useRef(false)
  const words = query.trim().toLowerCase().split(/\s+/)
  const matches = (value: string) =>
    words.every((word) => value.toLowerCase().includes(word))
  const seen = new Set<string>()
  const pages = [
    ...sidebarData.navGroups.flatMap((group) =>
      group.items.flatMap((item) => item.items ?? [item])
    ),
    ...sidebarData.sections
      .filter((section) => staff || !section.staffOnly)
      .flatMap((section) => section.items),
  ]
    .filter((item) => {
      if (
        !item.url ||
        item.menu ||
        (item.staffOnly && !staff) ||
        seen.has(item.url)
      )
        return false
      seen.add(item.url)
      return true
    })
    .map((item) => ({
      ...item,
      detail: item.url === '/team' ? 'Members and computer access' : undefined,
    }))
    .filter((item) => matches([item.title, item.detail, item.url].join(' ')))
  const themes = (
    [
      { title: 'Light', mode: 'light', icon: Sun },
      { title: 'Dark', mode: 'dark', icon: Moon },
      { title: 'System', mode: 'system', icon: Laptop },
    ] as const
  ).filter((item) => matches('Theme ' + item.title))
  const row =
    'flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-normal outline-none data-[selected=true]:bg-sidebar-accent data-[selected=true]:text-strong data-[selected=true]:[&_svg]:text-primary [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground'
  return (
    <Command
      label='Search'
      shouldFilter={false}
      loop
      onKeyDownCapture={(e) => {
        if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key))
          keyboard.current = true
      }}
      onPointerMoveCapture={(e) => {
        const last = pointer.current
        if (
          keyboard.current &&
          e.pointerType === 'mouse' &&
          last &&
          Math.hypot(e.clientX - last.x, e.clientY - last.y) < 5
        ) {
          e.stopPropagation()
          return
        }
        keyboard.current = false
        pointer.current = { x: e.clientX, y: e.clientY }
      }}
    >
      <div className='flex h-[min(492px,calc(100dvh-7rem))] flex-col overflow-hidden'>
        <div className='flex h-13 shrink-0 items-center gap-2.5 border-b px-4'>
          <Search
            className='size-4 shrink-0 text-muted-foreground'
            aria-hidden
          />
          <Command.Input
            autoFocus
            placeholder='Search…'
            value={query}
            onValueChange={setQuery}
            className='h-full min-w-0 flex-1 bg-transparent font-sans text-base font-normal text-strong outline-none placeholder:text-muted-foreground sm:text-sm'
          />
          <button
            type='button'
            className='py-2 text-sm text-muted-foreground sm:hidden'
            onClick={close}
          >
            Close
          </button>
        </div>
        <Command.List className='min-h-0 flex-1 [scrollbar-width:thin] [scrollbar-gutter:stable] overflow-y-auto overscroll-contain p-2'>
          {pages.length > 0 && (
            <Command.Group
              heading={<Heading title='Navigation' count={pages.length} />}
            >
              {pages.map(({ url, title, icon: Icon, detail }) => (
                <Command.Item
                  key={url}
                  value={url}
                  className={row}
                  onSelect={() => {
                    close()
                    void navigate({ to: url })
                  }}
                >
                  {Icon && <Icon aria-hidden />}
                  <span>
                    {title}
                    {detail && (
                      <span className='block text-xs font-normal text-muted-foreground'>
                        {detail}
                      </span>
                    )}
                  </span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {themes.length > 0 && (
            <Command.Group
              heading={<Heading title='Theme' count={themes.length} />}
            >
              {themes.map(({ mode, title, icon: Icon }) => (
                <Command.Item
                  key={mode}
                  value={mode}
                  className={row}
                  onSelect={() => {
                    close()
                    setMode(mode)
                  }}
                >
                  <Icon aria-hidden />
                  <span>{title}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          <Command.Empty className='py-10 text-center text-sm text-muted-foreground'>
            No results found.
          </Command.Empty>
        </Command.List>
      </div>
      <div className='hidden items-center gap-4 border-t px-4 py-2.5 text-xs text-muted-foreground sm:flex [&_kbd]:rounded-sm [&_kbd]:border [&_kbd]:bg-background [&_kbd]:px-1.5 [&_kbd]:py-0.5 [&_kbd]:font-mono'>
        <span>
          <kbd>↑ ↓</kbd> Navigate
        </span>
        <span>
          <kbd>↵</kbd> Select
        </span>
        <span className='ms-auto'>
          <kbd>Esc</kbd> Close
        </span>
      </div>
    </Command>
  )
}

function Heading({ title, count }: { title: string; count: number }) {
  return (
    <span className='flex items-center gap-2 px-2.5 py-2 text-xs font-medium text-muted-foreground'>
      <span>{title}</span>
      <span className='font-number tabular-nums'>{count}</span>
    </span>
  )
}
