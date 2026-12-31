import { type LinkProps } from '@tanstack/react-router'

type BaseNavItem = {
  title: string
  badge?: string
  icon?: React.ElementType
  // Other paths that make this item active, such as the pages of its
  // section sidebar.
  match?: string[]
  // Shown only to staff (members of the Arc Forge account).
  staffOnly?: boolean
  // A button that opens a menu in place of a link (settings-menu.tsx).
  menu?: 'notifications'
}

type NavLink = BaseNavItem & {
  url: LinkProps['to'] | (string & {})
  items?: never
}

type NavCollapsible = BaseNavItem & {
  items: (BaseNavItem & { url: LinkProps['to'] | (string & {}) })[]
  url?: never
}

type NavItem = NavCollapsible | NavLink

type NavGroup = {
  title: string
  items: NavItem[]
  // 'bottom' groups sit at the foot of the sidebar, as in the Blacksmith
  // console.
  place?: 'top' | 'bottom'
}

// A section with its own second sidebar, as the Blacksmith console's
// GitHub Actions: the main sidebar shows one item, the second sidebar the
// section's pages.
type NavSection = {
  title: string
  paths: string[]
  staffOnly?: boolean
  items: (BaseNavItem & { url: LinkProps['to'] | (string & {}) })[]
}

type SidebarData = {
  navGroups: NavGroup[]
  sections: NavSection[]
}

export type {
  SidebarData,
  NavGroup,
  NavItem,
  NavCollapsible,
  NavLink,
  NavSection,
}
