import { Link, Navigate, useLocation } from '@tanstack/react-router'
import { useAccounts, useFirstOrder } from '@/lib/accounts-api'
import { Header } from '@/components/layout/header'

// After Stripe: the first payment makes the account and Keycloak emails the
// buyer a link; they become its Owner when they open it.
export function FirstOrder({ order }: { order: string }) {
  const { data, error } = useFirstOrder(order)
  const text = error
    ? 'Could not read the order. Reload the page to try again.'
    : data?.account_id && ['confirmed', 'paid'].includes(data.status)
      ? data.purchase_account
        ? 'Payment confirmed. Continue this order to check setup.'
        : 'Payment received. Open the link we sent to your email to finish your account.'
      : data?.status === 'failure'
        ? 'Payment needs attention. Check this order before trying again.'
        : 'Waiting for the payment to finish.'
  return (
    <main
      id='content'
      className='flex flex-1 items-center justify-center p-4 sm:p-8'
    >
      <div className='flex w-full max-w-sm flex-col gap-4'>
        <h1 className='text-xl font-semibold'>Your agent order</h1>
        <p className='text-sm' role='status'>
          {text}
        </p>
        <Link
          to='/purchase/$order'
          params={{ order }}
          search={{ account: data?.purchase_account ?? undefined }}
        >
          Continue this order
        </Link>
      </div>
    </main>
  )
}

// Show first-time setup only after the directory confirms no memberships.
// Payment returns and invitations can arrive before this tab refreshes.
export function AccountGate({ children }: { children: React.ReactNode }) {
  const { data: accounts } = useAccounts()
  const pathname = useLocation({ select: (l) => l.pathname })
  const search: Record<string, unknown> = useLocation({
    select: (l) => l.search,
  })
  if (pathname.startsWith('/purchase/') || pathname === '/create-agent')
    return children
  const order = typeof search.order === 'string' ? search.order : null
  if (order)
    return (
      <>
        <Header title='Order' />
        <FirstOrder order={order} />
      </>
    )
  if (!accounts || accounts.length > 0) return children
  return <Navigate to='/create-agent' replace />
}
