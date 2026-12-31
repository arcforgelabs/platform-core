import { useState } from 'react'
import { Link, Outlet } from '@tanstack/react-router'
import { Menu, Plus, Search } from 'lucide-react'
import { getCookie } from '@/lib/cookies'
import { useScope } from '@/lib/organisation-context'
import { cn } from '@/lib/utils'
import { LayoutProvider } from '@/context/layout-provider'
import { useSearch, SearchProvider } from '@/context/search-provider'
import { usePhoneHeader } from '@/hooks/use-mobile'
import {
  useSidebar,
  SidebarInset,
  SidebarProvider,
} from '@/components/ui/sidebar'
import { AppSidebar } from '@/components/layout/app-sidebar'
import {
  SectionSidebar,
  SectionPanelProvider,
} from '@/components/layout/section-sidebar'
import { SkipToMain } from '@/components/skip-to-main'
import { SupportChat } from '@/components/support-chat'
import { PilotShell } from '@/features/gateways/pilot'
import { AccountGate } from '@/features/onboarding'
import { SetupNavigation } from '@/features/onboarding/setup-navigation'
import { ArcForgeWordmark } from '../arc-forge-wordmark'
import { useOrganisation } from './use-organisation'

type AuthenticatedLayoutProps = {
  children?: React.ReactNode
}

export function AuthenticatedLayout({ children }: AuthenticatedLayoutProps) {
  const scope = useScope()
  const [settingUp, setSettingUp] = useState(false)
  return (
    <SearchProvider>
      <LayoutProvider>
        {/* Desktop: the main sidebar starts as the icon rail, as the
            Blacksmith console (24 Nov 2026). The Arc Forge mark
            opens it (25 Nov 2026) and the choice is kept. The phone
            drawer opens on its own state. */}
        <SidebarProvider defaultOpen={getCookie('sidebar_state') === 'true'}>
          <PilotShell>
            <SectionPanelProvider>
              <SkipToMain />
              {!settingUp && <AppSidebar />}
              {!settingUp && <SectionSidebar />}
              <SidebarInset
                className={cn(
                  // Set content container, so we can use container queries
                  '@container/content',

                  // If layout is fixed, set the height
                  // to 100svh to prevent overflow
                  'has-data-[layout=fixed]:h-svh',

                  // If layout is fixed and sidebar is inset,
                  // set the height to 100svh - spacing (total margins) to prevent overflow
                  'peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100svh-(var(--spacing)*4))]',

                  // Desktop: the rounded panel keeps its shape at the window
                  // height, and long pages scroll inside it (24 Nov
                  // 2026). The scroll bar sits inside the panel.
                  'md:peer-data-[variant=inset]:h-[calc(100svh-(var(--spacing)*4))] md:peer-data-[variant=inset]:overflow-y-auto'
                )}
              >
                {!settingUp && <DrawerHeader />}
                <AccountGate key={scope.id ?? 'unassigned'}>
                  <SetupNavigation.Provider value={setSettingUp}>
                    {children ?? <Outlet />}
                  </SetupNavigation.Provider>
                </AccountGate>
                <SupportChat />
              </SidebarInset>
            </SectionPanelProvider>
          </PilotShell>
        </SidebarProvider>
      </LayoutProvider>
    </SearchProvider>
  )
}

function DrawerHeader() {
  const { canCreate } = useOrganisation()
  const { isMobile, toggleSidebar, openMobile } = useSidebar()
  const { setOpen } = useSearch()
  const phone = usePhoneHeader()
  if (!isMobile || phone) return null
  return (
    <header
      data-tablet-header
      className='sticky top-0 z-40 grid h-[58px] shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b bg-sidebar px-3'
    >
      <button
        type='button'
        aria-label='Open navigation'
        onClick={toggleSidebar}
        className='grid size-10 place-items-center rounded-full border bg-muted'
      >
        <Menu size={20} />
      </button>
      <ArcForgeWordmark
        aria-label='Arc Forge'
        className='h-6 w-auto text-strong'
      />
      <div className='flex items-center justify-end gap-1.5'>
        {!openMobile && canCreate && (
          <Link
            to='/create-agent'
            aria-label='New agent'
            className='grid size-10 place-items-center rounded-[10px]! bg-primary text-primary-foreground'
          >
            <Plus size={20} />
          </Link>
        )}
        <button
          type='button'
          aria-label='Search'
          onClick={() => setOpen(true)}
          className='grid size-10 place-items-center rounded-full border bg-muted'
        >
          <Search size={16} />
        </button>
      </div>
    </header>
  )
}
