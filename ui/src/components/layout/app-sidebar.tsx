import { useLayout } from '@/context/layout-provider'
import {
  useSidebar,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from '@/components/ui/sidebar'
import { AppTitle } from './app-title'
import { sidebarData } from './data/sidebar-data'
import { NavGroup } from './nav-group'
import { OrgSwitcher } from './org-switcher'
import { PilotInbox } from './pilot-inbox'
import { SectionSidebar } from './section-sidebar'
import { SidebarLive } from './sidebar-live'

// As the Blacksmith console: word mark, account switcher, the work, then
// the account items and the live box at the foot.
export function AppSidebar() {
  const { isMobile } = useSidebar()
  const { collapsible, variant } = useLayout()
  return (
    <Sidebar collapsible={collapsible} variant={variant}>
      <div className={isMobile ? 'flex min-h-0 flex-1' : 'contents'}>
        <div
          className={
            isMobile
              ? 'drawer-rail flex w-12 shrink-0 flex-col items-center pt-3'
              : 'contents'
          }
        >
          <SidebarHeader className='gap-1 pb-0'>
            {!isMobile && <AppTitle />}
            <OrgSwitcher />
          </SidebarHeader>
          <SidebarContent>
            {sidebarData.navGroups.map((props) => (
              <NavGroup key={props.title} {...props} />
            ))}
          </SidebarContent>
          {!isMobile && (
            <SidebarFooter>
              <PilotInbox />
              <SidebarLive />
            </SidebarFooter>
          )}
        </div>
        {isMobile && <SectionSidebar drawer />}
      </div>
      <SidebarRail />
    </Sidebar>
  )
}
