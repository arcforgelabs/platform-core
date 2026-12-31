import { createFileRoute } from '@tanstack/react-router'
import { Activity } from '@/features/team/activity'

export const Route = createFileRoute('/_authenticated/activity')({
  validateSearch: (
    s: Record<string, unknown>
  ): { account?: string; person?: string } => ({
    ...(typeof s.account === 'string' ? { account: s.account } : {}),
    ...(typeof s.person === 'string' && s.person ? { person: s.person } : {}),
  }),
  component: Activity,
})
