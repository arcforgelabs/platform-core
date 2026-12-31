import { useLocation, useNavigate } from '@tanstack/react-router'
import { Check, ChevronsUpDown } from 'lucide-react'
import { useMe } from '@/lib/api'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { useOrganisation } from './use-organisation'

function Initials({ name }: { name: string }) {
  return (
    <span
      aria-hidden='true'
      className='flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-primary text-[10px] leading-none font-semibold text-primary-foreground'
    >
      {name.slice(0, 2).toUpperCase()}
    </span>
  )
}

export function OrgSwitcher() {
  const { isMobile, setOpenMobile } = useSidebar()
  const { data: me } = useMe()
  const { active: current, accounts, scoped } = useOrganisation()
  const path = useLocation({ select: (l) => l.pathname })
  const navigate = useNavigate()
  const name =
    current?.name ??
    (accounts.length ? 'Select organisation' : (me?.name ?? ''))
  const options = scoped ? accounts : current ? [current] : []

  return (
    <SidebarMenu>
      <SidebarMenuItem className='md:flex md:h-9 md:items-center'>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              tooltip={name}
              aria-label={name || 'Organisation'}
              className='h-9 border border-sidebar-border group-data-[collapsible=icon]:border-transparent group-data-[collapsible=icon]:ps-[5px]! data-[state=open]:bg-sidebar-accent md:ps-[5px]'
            >
              <Initials name={name} />
              <span className='truncate font-medium text-strong group-data-[collapsible=icon]:hidden'>
                {name}
              </span>
              <ChevronsUpDown className='ms-auto text-muted-foreground group-data-[collapsible=icon]:hidden' />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className='w-72 max-w-[calc(100vw-1.5rem)] rounded-xl p-1.5'
            side={isMobile ? 'bottom' : 'right'}
            align='start'
            sideOffset={4}
          >
            {options.map((a) => (
              <DropdownMenuItem
                key={a.id}
                className='min-h-10 justify-between px-2.5'
                onSelect={() => {
                  if (scoped && a.id !== current?.id) {
                    void navigate({ to: path, search: { account: a.id } })
                    if (isMobile) setOpenMobile(false)
                  }
                }}
              >
                <span className='flex min-w-0 items-center gap-2'>
                  <Initials name={a.name} />
                  <span className='truncate font-medium'>{a.name}</span>
                </span>
                {a.id === current?.id && <Check className='text-strong' />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
