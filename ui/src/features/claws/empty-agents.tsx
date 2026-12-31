import { EmptyState } from '@/components/empty-state'
import { useOrganisation } from '@/components/layout/use-organisation'

export function EmptyAgents() {
  const { active } = useOrganisation()
  return (
    <EmptyState shape='cards' title='No agents yet'>
      {active?.role === 'owner'
        ? 'Create your first agent.'
        : 'Agents shared with you will appear here.'}
    </EmptyState>
  )
}
