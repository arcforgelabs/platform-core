import { Fragment, type ReactNode } from 'react'
import { Link, useLocation } from '@tanstack/react-router'
import { ChevronRight, Search, Plus, House } from 'lucide-react'
import { useMe } from '@/lib/api'
import { useSearch } from '@/context/search-provider'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { Badge } from '../ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { sectionOf } from './data/sidebar-data'
import { useSectionPanel } from './section-panel'
import { NotificationsButton } from './settings-menu'
import { SidebarPages } from './sidebar-pages'
import {
  type NavCollapsible,
  type NavItem,
  type NavLink,
  type NavGroup as NavGroupProps,
} from './types'
import { useOrganisation } from './use-organisation'

export function NavGroup({ title, items, place }: NavGroupProps) {
  const { state, isMobile, setOpenMobile } = useSidebar()
  const { setOpen } = useSearch()
  const href = useLocation({ select: (location) => location.href })
  const { canCreate } = useOrganisation()
  const me = useMe().data
  const staff = me?.staff === true
  const visible = items.filter((i) => staff || !i.staffOnly)
  function renderPage(item: NavItem) {
    const key = `${item.title}-${item.url}`

    if (item.menu === 'notifications')
      return (
        <Fragment key={key}>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip='Search'
              aria-label='Search'
              aria-haspopup='dialog'
              aria-keyshortcuts='Control+k Meta+k'
              onClick={() => {
                if (isMobile) setOpenMobile(false)
                setOpen(true)
              }}
            >
              <Search />
              <span>Search</span>
              {!isMobile && state === 'expanded' && (
                <kbd className='ms-auto text-xs text-muted-foreground'>
                  {/Mac|iPhone|iPad/.test(navigator.platform)
                    ? '⌘ K'
                    : 'Ctrl K'}
                </kbd>
              )}
            </SidebarMenuButton>
          </SidebarMenuItem>
          {isMobile && (
            <>
              {canCreate && (
                <SidebarMenuItem>
                  <SidebarMenuButton asChild>
                    <Link
                      to='/create-agent'
                      aria-label='New agent'
                      onClick={() => setOpenMobile(false)}
                    >
                      <Plus />
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={href === '/'}>
                  <Link
                    to='/'
                    aria-label='Home'
                    onClick={() => setOpenMobile(false)}
                  >
                    <House />
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </>
          )}
          {!me?.pilotAccount && <NotificationsButton />}
        </Fragment>
      )

    if (!item.items)
      return <SidebarMenuLink key={key} item={item} href={href} />

    if (state === 'collapsed' && !isMobile)
      return <SidebarMenuCollapsedDropdown key={key} item={item} href={href} />

    return <SidebarMenuCollapsible key={key} item={item} href={href} />
  }
  return (
    // No visible headings, as the Blacksmith console; the bottom group sits
    // at the foot of the sidebar.
    <SidebarGroup className={place === 'bottom' ? 'mt-auto' : undefined}>
      <SidebarGroupLabel className='sr-only'>{title}</SidebarGroupLabel>
      <SidebarMenu>
        {place === 'bottom' ? (
          visible.map(renderPage)
        ) : (
          <SidebarPages
            key={me?.uid ?? me?.email}
            viewer={me?.uid ?? me?.email}
            items={visible}
            active={(item) => checkIsActive(href, item)}
            renderPage={renderPage}
          />
        )}
      </SidebarMenu>
    </SidebarGroup>
  )
}

function NavBadge({ children }: { children: ReactNode }) {
  return <Badge className='rounded-full px-1 py-0 text-xs'>{children}</Badge>
}

function SidebarMenuLink({ item, href }: { item: NavLink; href: string }) {
  const { setOpenMobile, isMobile } = useSidebar()
  const panel = useSectionPanel()
  const active = checkIsActive(href, item)
  const target = sectionOf(String(item.url))
  const foldable = !isMobile && !panel.open && target
  const showing = panel.preview && panel.section === target
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        asChild
        isActive={active}
        tooltip={foldable ? undefined : item.title}
      >
        <Link
          to={item.url}
          aria-label={item.title}
          search={active && item.url === '/team' ? true : undefined}
          aria-expanded={foldable ? showing : undefined}
          aria-controls={foldable && showing ? 'section-panel' : undefined}
          onPointerEnter={(e) => {
            if (foldable && e.pointerType === 'mouse')
              panel.peek(e.currentTarget, foldable)
          }}
          onPointerLeave={() => {
            if (foldable) panel.leave()
          }}
          onKeyDown={(e) => {
            if (foldable && e.key === 'ArrowRight') {
              e.preventDefault()
              panel.peek(e.currentTarget, foldable, true)
            }
          }}
          onClick={(e) => {
            if (
              foldable &&
              !e.ctrlKey &&
              !e.metaKey &&
              !e.shiftKey &&
              !e.altKey
            ) {
              if (active) e.preventDefault()
              panel.setOpen(true)
            } else {
              panel.close()
              if (!isMobile || !target || active) setOpenMobile(false)
            }
          }}
        >
          {item.icon && <item.icon />}
          <span>{item.title}</span>
          {item.badge && <NavBadge>{item.badge}</NavBadge>}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

function SidebarMenuCollapsible({
  item,
  href,
}: {
  item: NavCollapsible
  href: string
}) {
  const { setOpenMobile } = useSidebar()
  return (
    <Collapsible
      asChild
      defaultOpen={checkIsActive(href, item, true)}
      className='group/collapsible'
    >
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton tooltip={item.title}>
            {item.icon && <item.icon />}
            <span>{item.title}</span>
            {item.badge && <NavBadge>{item.badge}</NavBadge>}
            <ChevronRight className='ms-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90 rtl:rotate-180' />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent className='CollapsibleContent'>
          <SidebarMenuSub>
            {item.items.map((subItem) => (
              <SidebarMenuSubItem key={subItem.title}>
                <SidebarMenuSubButton
                  asChild
                  isActive={checkIsActive(href, subItem)}
                >
                  <Link to={subItem.url} onClick={() => setOpenMobile(false)}>
                    {subItem.icon && <subItem.icon />}
                    <span>{subItem.title}</span>
                    {subItem.badge && <NavBadge>{subItem.badge}</NavBadge>}
                  </Link>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}

function SidebarMenuCollapsedDropdown({
  item,
  href,
}: {
  item: NavCollapsible
  href: string
}) {
  return (
    <SidebarMenuItem>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarMenuButton
            tooltip={item.title}
            isActive={checkIsActive(href, item)}
          >
            {item.icon && <item.icon />}
            <span>{item.title}</span>
            {item.badge && <NavBadge>{item.badge}</NavBadge>}
            <ChevronRight className='ms-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90' />
          </SidebarMenuButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent side='right' align='start' sideOffset={4}>
          <DropdownMenuLabel>
            {item.title} {item.badge ? `(${item.badge})` : ''}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {item.items.map((sub) => (
            <DropdownMenuItem key={`${sub.title}-${sub.url}`} asChild>
              <Link
                to={sub.url}
                className={`${checkIsActive(href, sub) ? 'bg-secondary' : ''}`}
              >
                {sub.icon && <sub.icon />}
                <span className='max-w-52 text-wrap'>{sub.title}</span>
                {sub.badge && (
                  <span className='ms-auto text-xs'>{sub.badge}</span>
                )}
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  )
}

function checkIsActive(href: string, item: NavItem, mainNav = false) {
  const path = href.split('?')[0]
  if (item.match?.some((p) => path === p || path.startsWith(`${p}/`)))
    return true
  return (
    href === item.url || // /endpint?search=param
    href.split('?')[0] === item.url || // endpoint
    !!item?.items?.filter((i) => i.url === href).length || // if child nav is active
    (mainNav &&
      href.split('/')[1] !== '' &&
      href.split('/')[1] === item?.url?.split('/')[1])
  )
}
