import {
  Activity,
  Server,
  Grid2x2Plus,
  UserRound,
  BarChart3,
  Bell,
  Bot,
  CreditCard,
  House,
  KeyRound,
  MonitorCog,
  Palette,
  LifeBuoy,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Ticket,
  Users,
  Wrench,
} from 'lucide-react'
import { type SidebarData } from '../types'

export const sidebarData: SidebarData = {
  navGroups: [
    {
      title: 'Run',
      items: [
        { title: 'Home', url: '/', icon: House },
        { title: 'Agents', url: '/agents', icon: Bot },
        { title: 'Customize', url: '/customize', icon: Grid2x2Plus },
        { title: 'Systems', url: '/systems', icon: Server },
        {
          title: 'People',
          url: '/team',
          icon: Users,
          match: ['/team', '/activity'],
        },
        { title: 'Support', url: '/support', icon: LifeBuoy },
        {
          title: 'Usage',
          url: '/usage',
          icon: BarChart3,
          match: ['/usage', '/billing'],
        },
      ],
    },
    {
      title: 'Manage',
      place: 'bottom',
      items: [
        {
          title: 'Staff',
          url: '/staff',
          icon: Wrench,
          match: ['/staff'],
          staffOnly: true,
        },
        {
          title: 'Settings',
          url: '/settings/general',
          icon: Settings,
          match: ['/settings'],
        },
        {
          title: 'Notifications',
          url: '/',
          icon: Bell,
          menu: 'notifications',
        },
      ],
    },
  ],
  sections: [
    { title: 'Systems', paths: ['/systems'], items: [] },
    { title: 'Customize', paths: ['/customize'], items: [] },
    { title: 'Support', paths: ['/support'], items: [] },
    {
      title: 'Staff',
      paths: ['/staff'],
      staffOnly: true,
      items: [
        { title: 'Accounts', url: '/staff/accounts', icon: Users },
        { title: 'Provisioning', url: '/staff/provisioning', icon: MonitorCog },
        { title: 'Tickets', url: '/staff/tickets', icon: Ticket },
      ],
    },
    {
      title: 'People',
      paths: ['/team', '/activity'],
      items: [
        { title: 'Permissions', url: '/team', icon: ShieldCheck },
        { title: 'Activity', url: '/activity', icon: Activity },
      ],
    },
    {
      title: 'Usage & Billing',
      // These routes use inline tabs. Keep the items in command search.
      paths: [],
      items: [
        { title: 'Overview', url: '/usage', icon: BarChart3 },
        { title: 'Billing', url: '/billing', icon: CreditCard },
      ],
    },
    {
      title: 'Settings',
      paths: ['/settings'],
      items: [
        { title: 'General', url: '/settings/general', icon: SlidersHorizontal },
        { title: 'Account', url: '/settings/account', icon: UserRound },
        {
          title: 'Security and login',
          url: '/settings/security',
          icon: ShieldCheck,
        },
        { title: 'Notifications', url: '/settings/notifications', icon: Bell },
        { title: 'Appearance', url: '/settings/appearance', icon: Palette },
        // Each product's settings, under the product's own rail icon and
        // name (25 Nov 2026).
        { title: 'Access grants', url: '/settings/agents', icon: KeyRound },
      ],
    },
  ],
}

// The section whose second sidebar this path opens, if any.
export function sectionOf(pathname: string) {
  return sidebarData.sections.find((s) =>
    s.paths.some((p) => pathname === p || pathname.startsWith(`${p}/`))
  )
}
