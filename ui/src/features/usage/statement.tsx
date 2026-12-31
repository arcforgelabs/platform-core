import { useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ApiError, getJson, sendJson } from '@/lib/api'
import { consolePreview } from '@/lib/console-preview'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { LoadingItems } from '@/components/ui/skeleton'
import { Credits } from '@/features/onboarding/cloud-agent'
import type {
  BillingProfile,
  PaymentPortal,
} from '../../../worker/billing/profile-contract'
import { CreditPacks } from './credit-packs'
import { FilterSelect } from './filter-select'

type Invoice = {
  id: string
  reference: string | null
  status: string
  issuedAt: number
  currency: string
  totalMinor: number
  paidMinor: number
  hosted: boolean
}
type Statement =
  | { state: 'wallet'; accountId: string }
  | { state: 'review' }
  | {
      state: 'observed'
      accountId: string
      currency: string
      profile?: BillingProfile | null
      sandbox?: boolean
      prepaidAudMinor: number
      latestInvoicesPaidMinor: number
      latestInvoicesCreditAppliedMinor: number
      periods: { orderId: string; paidThrough: number; paidMinor: number }[]
      invoices: Invoice[]
      nextCursor: string | null
      historyIncomplete: boolean
    }
const displayDate = (ms: number) =>
  new Date(ms).toLocaleDateString('en-AU', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10)
function amount(minor: number, currency: string) {
  if (currency === 'AUD' && !Number.isInteger(minor))
    return (
      'A$' +
      (minor / 100).toLocaleString('en-AU', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 8,
      })
    )
  const formatter = new Intl.NumberFormat('en-AU', {
    style: 'currency',
    currency,
    currencyDisplay: currency === 'AUD' ? 'symbol' : 'code',
  })
  return (
    (currency === 'AUD' ? 'A' : '') +
    formatter.format(
      minor / 10 ** (formatter.resolvedOptions().maximumFractionDigits ?? 2)
    )
  )
}

export function OrganisationStatement({
  accountId,
  fallback = null,
  overview = false,
}: {
  accountId: string
  fallback?: React.ReactNode
  overview?: boolean
}) {
  const [status, setStatus] = useState('')
  const [month, setMonth] = useState('')
  const [previewOpen, setPreviewOpen] = useState(false)
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  const previewPath =
    '/api/accounts/' + encodeURIComponent(accountId) + '/billing/preview-card'
  async function confirmTestCard() {
    if (!consolePreview) return
    setOpening(true)
    setFailed(false)
    try {
      await sendJson('POST', previewPath)
      await query.refetch({ throwOnError: true })
      setPreviewOpen(false)
    } catch {
      setFailed(true)
    } finally {
      setOpening(false)
    }
  }
  async function updateMethod() {
    setOpening(true)
    setFailed(false)
    try {
      const { url } = await sendJson<PaymentPortal>(
        'POST',
        '/api/accounts/' + encodeURIComponent(accountId) + '/billing/portal'
      )
      if (consolePreview && url === previewPath) {
        setPreviewOpen(true)
        setOpening(false)
        return
      }
      if (new URL(url).origin !== 'https://billing.stripe.com')
        throw new Error('Invalid portal')
      window.location.assign(url)
    } catch {
      setFailed(true)
      setOpening(false)
    }
  }
  const path =
    '/api/accounts/' + encodeURIComponent(accountId) + '/billing/statement'
  // Stripe returns on cancellation too. Only a fresh statement can confirm payment.
  const [refreshUntil] = useState(() =>
    consolePreview &&
    new URLSearchParams(window.location.search).get('checkout') === 'return'
      ? Date.now() + 60000
      : 0
  )
  const query = useInfiniteQuery({
    queryKey: ['statement', path],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      getJson<Statement>(
        path + (pageParam ? '?after=' + encodeURIComponent(pageParam) : '')
      ),
    getNextPageParam: (page) =>
      page.state === 'observed' ? page.nextCursor : null,
    retry: false,
    refetchInterval: (q) => {
      const page = q.state.data?.pages[0]
      if (
        q.state.error instanceof ApiError &&
        [401, 403, 404].includes(q.state.error.status)
      )
        return false
      if (page?.state !== 'observed') return false
      return page.sandbox && Date.now() < refreshUntil ? 5000 : 30000
    },
    refetchIntervalInBackground: true,
    gcTime: 0,
  })
  if (query.error instanceof ApiError && query.error.status === 404)
    return overview && consolePreview ? (
      <Credits account={accountId} compact />
    ) : (
      fallback
    )
  if (query.isPending)
    return (
      <LoadingItems
        label='Loading billing details…'
        layout='billing'
        count={2}
      />
    )
  if (query.isError)
    return (
      <div role='alert'>
        Billing details are unavailable.{' '}
        <Button variant='outline' onClick={() => void query.refetch()}>
          Retry billing
        </Button>
      </div>
    )
  const pages = query.data.pages
  const first = pages[0]
  if (first.state === 'wallet' && first.accountId === accountId)
    return <Credits key={accountId} account={accountId} compact />
  if (
    first.state !== 'observed' ||
    pages.some((p) => p.state !== 'observed' || p.accountId !== accountId)
  )
    return (
      <p role='status' className='text-sm text-muted-foreground'>
        Your statement is under review.
      </p>
    )
  const invoices = pages.flatMap((p) =>
    p.state === 'observed' ? p.invoices : []
  )
  const periods = !overview && first.periods.length > 0 && (
    <div className='text-xs text-muted-foreground'>
      {first.periods.map((p) => (
        <details key={p.orderId}>
          <summary className='cursor-pointer'>
            Paid until {displayDate(p.paidThrough)} (UTC)
          </summary>
          <p className='mt-1 break-all'>Order {p.orderId}</p>
          <time dateTime={new Date(p.paidThrough).toISOString()}>
            {new Date(p.paidThrough)
              .toISOString()
              .replace('T', ' ')
              .slice(0, 19)}{' '}
            UTC
          </time>
        </details>
      ))}
    </div>
  )

  const card = first.profile?.card

  const summary = (
    <div className='mt-4 space-y-2'>
      <div className='flex items-center justify-between gap-2 text-sm'>
        <span className='text-muted-foreground'>
          {first.sandbox ? 'Paid on latest invoice' : 'Paid on latest invoices'}
        </span>
        <span>{amount(first.latestInvoicesPaidMinor, first.currency)}</span>
      </div>
      {!!first.latestInvoicesCreditAppliedMinor && (
        <p className='text-xs text-muted-foreground'>
          Invoice credit applied{' '}
          {amount(first.latestInvoicesCreditAppliedMinor, first.currency)}
        </p>
      )}
      {periods}
    </div>
  )
  const visible = invoices.filter(
    (i) =>
      (!status || i.status === status) && date(i.issuedAt).startsWith(month)
  )
  return (
    <div className='mx-auto w-full max-w-[1080px] space-y-8'>
      <div className='grid gap-3 @lg/content:grid-cols-2'>
        <section
          aria-label='Pay as you go'
          className='flex flex-col justify-between gap-4 rounded-xl bg-card p-5'
        >
          <h2 className='font-semibold'>Pay as you go</h2>
          <p className='text-sm text-muted-foreground'>
            Start a cloud agent with A$10 in available credit. Add more when
            your balance reaches A$5.
          </p>
          {first.prepaidAudMinor <= 500 && (
            <p role='status' className='text-sm text-warn'>
              Low balance. Add credits to keep your agents running.
            </p>
          )}
        </section>
        {consolePreview && !first.sandbox ? (
          <Credits account={accountId} compact>
            {summary}
          </Credits>
        ) : (
          <section className='rounded-xl bg-card p-5'>
            <div className='flex flex-wrap items-center justify-between gap-4'>
              <div>
                <h2 className='text-sm text-muted-foreground'>
                  Prepaid balance
                </h2>
                <p className='mt-1 text-2xl font-semibold tabular-nums'>
                  {amount(Math.round(first.prepaidAudMinor), 'AUD')}
                </p>
              </div>
              <CreditPacks key={accountId} accountId={accountId} />
            </div>
            {first.sandbox && (
              <p className='mt-3 text-xs text-muted-foreground'>
                Stripe and Metronome sandbox. Use a test card. Agents use the
                shared sandbox meter.
              </p>
            )}
            {(!first.sandbox || invoices.length > 0) && summary}
          </section>
        )}
      </div>
      {!overview && (
        <>
          {first.profile && (
            <section className='space-y-4'>
              <div className='flex flex-wrap items-center justify-between gap-2 px-3'>
                <h2 className='text-lg font-semibold'>Payment details</h2>
                {first.profile.canUpdate && (
                  <Button
                    className='rounded-full border border-foreground/45 bg-card hover:border-foreground/70 hover:bg-accent'
                    size='sm'
                    variant='secondary'
                    disabled={opening}
                    onClick={() => void updateMethod()}
                  >
                    {opening ? 'Opening Stripe\u2026' : 'Add payment method'}
                  </Button>
                )}
                {consolePreview && previewOpen && (
                  <Dialog open onOpenChange={setPreviewOpen}>
                    <DialogContent>
                      <DialogTitle>Add payment method</DialogTitle>
                      <DialogDescription>
                        Local preview only. Set a simulated card as the default
                        without making a payment.
                      </DialogDescription>
                      <Button
                        disabled={opening}
                        onClick={() => void confirmTestCard()}
                      >
                        Use test card
                      </Button>
                      {failed && (
                        <p role='alert'>Could not update the test card.</p>
                      )}
                    </DialogContent>
                  </Dialog>
                )}
              </div>
              <div className='space-y-2 rounded-xl bg-card p-4'>
                {card ? (
                  <>
                    <div className='flex items-center justify-between gap-3'>
                      <span className='text-xl font-medium first-letter:uppercase'>
                        {card.brand} &bull;&bull;&bull;&bull; {card.last4}
                      </span>
                      <span className='rounded-md bg-muted px-2 py-1 text-xs'>
                        Default
                      </span>
                    </div>
                    <p className='text-sm text-muted-foreground'>
                      {card.expMonth && card.expYear && (
                        <>
                          Expires {String(card.expMonth).padStart(2, '0')}/
                          {card.expYear}
                        </>
                      )}
                      {card.createdAt && (
                        <> &middot; Created {displayDate(card.createdAt)}</>
                      )}
                    </p>
                    {first.profile.canUpdate && (
                      <p className='pt-4 text-xs text-muted-foreground'>
                        Adding a card makes it your default payment method.
                      </p>
                    )}
                  </>
                ) : (
                  'Default card unavailable'
                )}
              </div>
              {failed && !previewOpen && (
                <p role='alert'>Stripe did not open. Try again.</p>
              )}
              <div className='px-3 pt-5'>
                <h2 className='text-lg font-semibold'>Billing information</h2>
                <p className='text-sm text-muted-foreground'>
                  These details appear on your invoices.
                </p>
              </div>
              <dl className='divide-y rounded-xl bg-card px-4 text-sm'>
                {[
                  ['Name', first.profile.name],
                  ['Invoice email', first.profile.email],
                  ['Country', first.profile.country],
                ].map(([k, v]) => (
                  <div
                    key={k}
                    className='grid grid-cols-[minmax(6rem,1fr)_3fr] gap-2 py-3'
                  >
                    <dt className='text-muted-foreground'>{k}</dt>
                    <dd className='break-all'>{v || 'Unavailable'}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          <section className='space-y-4 px-3'>
            <h2 className='text-lg font-semibold'>Invoices</h2>
            {!!invoices.length && (
              <div className='flex flex-wrap gap-2 text-sm'>
                <FilterSelect
                  aria-label='Invoice month'
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                >
                  <option value=''>All dates</option>
                  {Array.from(
                    new Set(invoices.map((i) => date(i.issuedAt).slice(0, 7)))
                  ).map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </FilterSelect>
                <FilterSelect
                  aria-label='Invoice status'
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value=''>All statuses</option>
                  {Array.from(new Set(invoices.map((i) => i.status))).map(
                    (v) => (
                      <option key={v}>{v}</option>
                    )
                  )}
                </FilterSelect>
              </div>
            )}
            {!invoices.length ? (
              <p>No invoices issued yet.</p>
            ) : (
              <div className='overflow-x-auto'>
                <table
                  className='w-full text-left text-sm'
                  aria-label='Invoice history'
                >
                  <thead className='text-xs text-muted-foreground'>
                    <tr>
                      <th className='py-3 font-medium'>Date (UTC)</th>
                      <th className='hidden font-medium @lg/content:table-cell'>
                        Type
                      </th>
                      <th className='font-medium'>Reference</th>
                      <th className='font-medium'>Status</th>
                      <th className='text-right font-medium'>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!visible.length && (
                      <tr>
                        <td colSpan={5}>No matching invoices loaded.</td>
                      </tr>
                    )}
                    {visible.map((i) => (
                      <tr key={i.id} className='border-t'>
                        <td className='py-4 pr-2'>{displayDate(i.issuedAt)}</td>
                        <td className='hidden @lg/content:table-cell'>
                          {first.sandbox ? 'Credits' : 'Subscription'}
                        </td>
                        <td className='max-w-36 break-words'>
                          {i.hosted ? (
                            <a
                              className='underline underline-offset-4'
                              href={path + '/' + encodeURIComponent(i.id)}
                              target='_blank'
                              rel='noreferrer'
                              aria-label={
                                'View invoice ' +
                                (i.reference ?? date(i.issuedAt))
                              }
                            >
                              {i.reference ?? 'View invoice'}
                            </a>
                          ) : (
                            (i.reference ?? 'Invoice')
                          )}
                        </td>
                        <td>
                          <span className='rounded-md bg-muted px-2 py-1 text-xs capitalize'>
                            {i.status}
                          </span>
                        </td>
                        <td className='text-right tabular-nums'>
                          {amount(i.totalMinor, i.currency)}
                          {i.paidMinor !== i.totalMinor && (
                            <p className='text-xs text-muted-foreground'>
                              Paid {amount(i.paidMinor, i.currency)}
                            </p>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {pages.some(
              (p) => p.state === 'observed' && p.historyIncomplete
            ) && <p role='status'>Some older invoices are unavailable.</p>}
            {query.hasNextPage && (
              <Button
                variant='outline'
                disabled={query.isFetching}
                onClick={() => void query.fetchNextPage()}
              >
                Older invoices
              </Button>
            )}
          </section>
        </>
      )}
    </div>
  )
}
