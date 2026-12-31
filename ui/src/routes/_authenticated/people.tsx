import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/people')({
  validateSearch: (s: Record<string, unknown>) => ({
    view: typeof s.view === 'string' ? s.view : undefined,
    account: typeof s.account === 'string' ? s.account : undefined,
  }),
  beforeLoad: ({ search }) => {
    throw redirect({
      to: search.view === 'activity' ? '/activity' : '/team',
      search: { account: search.account },
      replace: true,
    })
  },
})
