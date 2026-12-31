import { createFileRoute } from '@tanstack/react-router'
import { Usage } from '@/features/usage'

export const Route = createFileRoute('/_authenticated/usage')({
  validateSearch: (s: Record<string, unknown>): { account?: string } =>
    typeof s.account === 'string' && /^c[0-9a-hjkmnp-tv-z]{5}$/.test(s.account)
      ? { account: s.account }
      : {},
  component: Usage,
})
