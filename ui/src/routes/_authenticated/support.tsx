import { createFileRoute } from '@tanstack/react-router'
import { Support } from '@/features/support'

export const Route = createFileRoute('/_authenticated/support')({
  validateSearch: (
    search: Record<string, unknown>
  ): {
    account?: string
    ticket?: string
    requests?: boolean
    compose?: boolean
    agent?: string
  } => {
    const account = search.account
    const draft =
      search.requests === true && !search.ticket
        ? { requests: true }
        : search.compose === true && !search.ticket
          ? {
              compose: true,
              agent:
                typeof search.agent === 'string' ? search.agent : undefined,
            }
          : {}
    if (
      typeof account !== 'string' ||
      !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(account)
    )
      return account === undefined ? draft : {}
    const ticket = search.ticket
    return {
      account,
      ...draft,
      ticket:
        typeof ticket === 'string' && /^s[0-9a-hjkmnp-tv-z]{9}$/.test(ticket)
          ? ticket
          : undefined,
    }
  },
  component: Support,
})
