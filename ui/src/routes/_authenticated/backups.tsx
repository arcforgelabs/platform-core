import { createFileRoute, redirect } from '@tanstack/react-router'

// Keep bookmarks from the old agent menu without a standalone page.
export const Route = createFileRoute('/_authenticated/backups')({
  validateSearch: (s: Record<string, unknown>): { agent?: string } =>
    typeof s.agent === 'string' && s.agent ? { agent: s.agent } : {},
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/agents',
      search: { backup: search.agent },
      replace: true,
    })
  },
})
