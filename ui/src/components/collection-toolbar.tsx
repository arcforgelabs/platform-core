import { createPortal } from 'react-dom'
import { usePhoneHeader } from '@/hooks/use-mobile'
import { EmptyState } from '@/components/empty-state'
import { useHeaderActionsSlot } from '@/components/layout/header-actions'

type CollectionToolbarProps = {
  status: React.ReactNode
  children?: React.ReactNode
  /** The page's main action. On a phone it moves to the header pill. */
  action?: React.ReactNode
}

export function CollectionToolbar({
  status,
  children,
  action,
}: CollectionToolbarProps) {
  const slot = useHeaderActionsSlot()
  const phone = usePhoneHeader()
  const inHeader = phone && slot !== null
  return (
    <div className='flex items-center justify-end gap-2'>
      {status}
      {children}
      {inHeader ? createPortal(action, slot) : action}
    </div>
  )
}

// One message for a search with no results.
export function NoMatch({ search }: { search: string }) {
  return (
    <EmptyState item='ghost' title={`Nothing matches “${search.trim()}”`}>
      Try another word.
    </EmptyState>
  )
}
