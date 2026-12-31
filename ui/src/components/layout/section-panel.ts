import { createContext, useContext, type RefObject } from 'react'
import { useDrawerLayout } from '@/hooks/use-mobile'
import type { NavSection } from './types'

export const SectionPanelContext = createContext<{
  deviceSlot: HTMLDivElement | null
  setDeviceSlot: (node: HTMLDivElement | null) => void
  section?: NavSection
  open: boolean
  setOpen: (value: boolean) => void
  preview: boolean
  peek: (trigger: HTMLElement, section: NavSection, focus?: boolean) => void
  leave: () => void
  cancel: () => void
  close: () => void
  panel: RefObject<HTMLElement | null>
} | null>(null)
export function useSectionPanel() {
  const context = useContext(SectionPanelContext)
  if (!context) throw Error('Missing SectionPanelProvider')
  return context
}

// A docked panel already names the section. Keep the heading for assistive
// technology and restore it visually when the panel is collapsed.
export function useSectionHeading(title: string) {
  const panel = useContext(SectionPanelContext)
  const drawer = useDrawerLayout()
  if (drawer || !panel?.section) return undefined
  if (panel.open && panel.section.title === title) return 'sr-only'
  return 'text-sm font-medium text-foreground'
}
