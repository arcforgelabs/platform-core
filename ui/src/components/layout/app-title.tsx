import { Link } from '@tanstack/react-router'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  SidebarMenu,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { ArcForgeWordmark, ArcForgeWordmarkAF } from '../arc-forge-wordmark'
import { Button } from '../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

// The sidebar head. Desktop: the Arc Forge mark opens and closes the
// sidebar (25 Nov 2026; Home is its own button). The rail shows the
// AF of the word mark; as the sidebar opens, the rest of the word mark comes
// out after it, so the AF never moves. The phone drawer shows the full word
// mark and a close cross.
export function AppTitle() {
  const { setOpenMobile, isMobile, state, toggleSidebar } = useSidebar()

  if (!isMobile) {
    const open = state === 'expanded'
    const label = open ? 'Collapse sidebar' : 'Expand sidebar'
    return (
      <SidebarMenu>
        <SidebarMenuItem className='flex h-14 items-center'>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type='button'
                onClick={toggleSidebar}
                aria-label={label}
                aria-expanded={open}
                className='-ms-1 flex h-10 items-center rounded-md px-1 text-strong outline-hidden hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring'
              >
                {/* The word mark at 32 px is 103 px wide; its AF is 31 px.
                    The AF stays put while the rest fades in after it. */}
                <span
                  className={cn(
                    'relative block h-8 overflow-hidden transition-[width] duration-200 ease-linear',
                    open ? 'w-[104px]' : 'w-[31px]'
                  )}
                >
                  <ArcForgeWordmark
                    aria-hidden
                    className={cn(
                      'absolute inset-y-0 start-0 h-8 w-auto max-w-none transition-opacity duration-200',
                      open ? 'opacity-100' : 'opacity-0'
                    )}
                  />
                  <ArcForgeWordmarkAF
                    aria-hidden
                    className={cn(
                      'absolute inset-y-0 start-0 h-8 w-auto transition-opacity duration-200',
                      open ? 'opacity-0' : 'opacity-100'
                    )}
                  />
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent side='right'>{label}</TooltipContent>
          </Tooltip>
        </SidebarMenuItem>
      </SidebarMenu>
    )
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem className='flex h-14 items-center gap-1'>
        <Link
          to='/'
          onClick={() => setOpenMobile(false)}
          aria-label='Arc Forge console home'
          className='flex min-w-0 flex-1 items-center gap-2.5 rounded-md outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring'
        >
          <ArcForgeWordmark aria-hidden className='h-8 w-auto text-strong' />
        </Link>
        <Button
          variant='ghost'
          size='icon'
          className='size-8 scale-125'
          onClick={() => setOpenMobile(false)}
        >
          <X />
          <span className='sr-only'>Close navigation</span>
        </Button>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
