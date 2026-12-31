import { createFileRoute } from '@tanstack/react-router'
import { Header } from '@/components/layout/header'
import { Purchase } from '@/features/onboarding/purchase'

export const Route = createFileRoute('/_authenticated/purchase/$order')({
  validateSearch: (search: Record<string, unknown>): { account?: string } => ({
    account:
      typeof search.account === 'string' &&
      /^c[0-9a-hjkmnp-tv-z]{5}$/.test(search.account)
        ? search.account
        : undefined,
  }),
  component: function Order() {
    const { order } = Route.useParams()
    const { account } = Route.useSearch()
    return (
      <>
        <Header title='Order' />
        <Purchase
          key={order + (account ?? '')}
          order={order}
          account={account}
        />
      </>
    )
  },
})
