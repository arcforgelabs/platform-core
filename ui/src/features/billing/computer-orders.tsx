import { useQuery } from '@tanstack/react-query'
import { getJson } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { LoadingItems } from '@/components/ui/skeleton'

type ComputerOrders = {
  accountId: string
  more: boolean
  portalAvailable: boolean
  orders: {
    name: string | null
    plan: string
    details: {
      renewal: 'on' | 'off' | 'unknown'
      periodEnd: number | null
      latest: {
        reference: string | null
        issued: number
        status: 'paid' | 'open' | 'void' | 'uncollectible'
        totalAudMinor: number
      } | null
    } | null
  }[]
}

const date = (ms: number) =>
  new Date(ms).toLocaleDateString('en-AU', {
    timeZone: 'UTC',
    dateStyle: 'medium',
  })
const status = {
  paid: 'Paid',
  open: 'Open',
  void: 'Void',
  uncollectible: 'Uncollectible',
}
const renewal = { on: 'On', off: 'Off', unknown: 'Unavailable' }
const aud = new Intl.NumberFormat('en-AU', {
  style: 'currency',
  currency: 'AUD',
  currencyDisplay: 'code',
})

export function ComputerOrders({
  accountId,
  viewer,
  withPortal,
}: {
  accountId: string
  viewer: string
  withPortal?: (card: React.ReactNode) => React.ReactNode
}) {
  const q = useQuery({
    queryKey: ['computer-billing', viewer, accountId],
    queryFn: () =>
      getJson<ComputerOrders>(
        `/api/accounts/${encodeURIComponent(accountId)}/billing/computers`
      ),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
  })
  const card = (
    <Card className='min-w-0 gap-4 p-4 sm:p-6'>
      <h2 className='text-sm font-semibold text-strong'>
        Paid computer orders
      </h2>
      {q.isPending ? (
        <LoadingItems label='Loading computer billing…' />
      ) : q.isError || q.data.accountId !== accountId ? (
        <div role='alert'>
          Computer billing is unavailable.{' '}
          <Button variant='outline' onClick={() => void q.refetch()}>
            Retry billing
          </Button>
        </div>
      ) : !q.data.orders.length ? (
        <p>
          No paid computer orders for this organisation. Computers set up by
          staff may have separate billing.
        </p>
      ) : (
        <>
          <p className='text-sm text-muted-foreground'>
            {q.data.more ? 'Showing the five most recent paid orders. ' : ''}
            Orders can include computers you no longer use.
          </p>
          <ul className='divide-y text-sm'>
            {q.data.orders.map(({ name, plan, details }, i) => {
              const invoice = details?.latest
              return (
                <li key={i} className='space-y-2 py-3 break-words'>
                  <h3 className='font-semibold'>
                    {name || 'Computer'} · {plan}
                  </h3>
                  <p>
                    Automatic renewal{' · '}
                    {details ? renewal[details.renewal] : 'Unavailable'}
                  </p>
                  {details?.periodEnd && (
                    <p>Current period ends {date(details.periodEnd)} (UTC)</p>
                  )}
                  {invoice ? (
                    <p className='tabular-nums'>
                      Latest invoice {invoice.reference} ·{' '}
                      {date(invoice.issued)} (UTC) ·{' '}
                      {aud.format(invoice.totalAudMinor / 100)} ·{' '}
                      {status[invoice.status]}
                    </p>
                  ) : (
                    <p className='text-muted-foreground'>
                      Latest invoice unavailable.
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </Card>
  )

  return withPortal &&
    !q.isError &&
    q.data?.accountId === accountId &&
    q.data.portalAvailable
    ? withPortal(card)
    : card
}
