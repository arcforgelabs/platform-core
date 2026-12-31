import { createFileRoute } from '@tanstack/react-router'
import { Team } from '@/features/team'

export const Route = createFileRoute('/_authenticated/team')({
  // ?account= picks one of the viewer's accounts; none means the first.
  validateSearch: (s: Record<string, unknown>): { account?: string } =>
    typeof s.account === 'string' && /^c[0-9a-hjkmnp-tv-z]{5}$/.test(s.account)
      ? { account: s.account }
      : {},
  component: Team,
})
