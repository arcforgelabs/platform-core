import { useState } from 'react'
import {
  Building2,
  CreditCard,
  ExternalLink,
  FileText,
  Mail,
} from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, demo, useMe } from '@/lib/api'
import {
  type Billing as BillingData,
  type PortalBox,
  openBillingPortal,
  useBilling,
  useUsage,
} from '@/lib/console-api'
import { day, money } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/empty-state'
import { useOrganisation } from '@/components/layout/use-organisation'
import { More } from '@/components/more'
import { QueryView } from '@/components/page'
import { OrganisationStatement } from '@/features/usage/statement'
import { UsagePage } from '@/features/usage/usage-page'
import { ComputerOrders } from './computer-orders'
import { ModelSettings } from './model-settings'

const soon = () =>
  toast('Billing opens the Stripe customer portal when it is connected.')

// Before billing is connected: the same layout, with dashes and no
// invoices (25 Nov 2026: the layout is always there, never a
// Coming soon card).
const notConnected: BillingData = {
  plan: '–',
  renews: '',
  items: [],
  invoices: [],
}

export function Billing() {
  const me = useMe()
  const { active, accounts, requested } = useOrganisation()
  const restricted = !!active && active.role !== 'owner'
  const query = useBilling(!restricted && (!active || demo))
  if (restricted)
    return (
      <UsagePage description='Credits, payment details and invoices.'>
        <p>Organisation billing is unavailable for this account.</p>
      </UsagePage>
    )
  if (me.isError) return <p role='alert'>Billing unavailable.</p>
  const other =
    accounts.length > 1 ||
    (requested !== undefined && (!active || active.id !== accounts[0]?.id))
  const missing = query.error instanceof ApiError && query.error.status === 404
  return (
    <UsagePage description='Credits, payment details and invoices.'>
      {missing || other || (active && !demo) ? (
        <AccountBilling />
      ) : (
        <QueryView query={query} what='Billing'>
          {(billing) => <BillingView billing={billing} />}
        </QueryView>
      )}
    </UsagePage>
  )
}

function AccountBilling() {
  const me = useMe()
  const { active, requested } = useOrganisation()
  const legacy = <BillingView billing={notConnected} />
  const scoped = (me.data?.accounts?.length ?? 0) > 1 || requested !== undefined
  if (scoped && active?.role !== 'owner')
    return <p>Organisation billing is unavailable for this account.</p>
  if (active?.role !== 'owner' || demo || !me.data) return legacy
  const single = me.data.accounts?.length === 1
  return (
    <OrganisationStatement
      key={active.id}
      accountId={active.id}
      fallback={
        <div className='space-y-4'>
          <ComputerOrders
            accountId={active.id}
            viewer={me.data.uid ?? me.data.email}
            withPortal={
              single
                ? (card) => (
                    <BillingView billing={notConnected} computers={card} />
                  )
                : undefined
            }
          />
          {single && (
            <More label='Model settings'>
              <ModelSettings />
            </More>
          )}
        </div>
      }
    />
  )
}

// As the Blacksmith console's Usage & Billing (24 Nov 2026): a
// total card, a details card with Update buttons, then the invoice
// history. Every Update and the portal button open the Stripe customer
// portal: card, email, invoices and cancel (with a reason step). Only an
// Owner may open it; the Worker checks.
function BillingView({
  billing,
  computers,
}: {
  billing: BillingData
  computers?: React.ReactNode
}) {
  const [boxes, setBoxes] = useState<PortalBox[] | null>(null)
  const [busy, setBusy] = useState(false)
  const { data: usage } = useUsage()
  const { data: me } = useMe()
  const org = me?.accounts?.[0]?.name
  const manage = async (orderId?: string) => {
    if (demo) return soon()
    setBusy(true)
    try {
      const res = await openBillingPortal(orderId)
      if ('url' in res) window.location.assign(res.url)
      else setBoxes(res.boxes)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Billing did not open.')
    } finally {
      setBusy(false)
    }
  }
  const update = (label: string) => (
    <Button
      variant='outline'
      size='sm'
      className='h-7 rounded-full px-2.5 text-xs'
      aria-label={`Update ${label}`}
      disabled={busy}
      onClick={() => manage()}
    >
      <ExternalLink className='size-3' /> Update
    </Button>
  )
  return (
    <div className='space-y-4'>
      <div className='grid gap-4 @3xl/content:grid-cols-2'>
        {computers ?? (
          <Card className='min-w-0 gap-0 p-4 sm:p-6'>
            <div className='font-number text-4xl font-semibold text-strong tabular-nums'>
              {usage ? money(usage.included.used, usage.currency) : '–'}
            </div>
            <p className='mt-1 text-sm text-muted-foreground'>
              {usage
                ? `${day(usage.periodStart)} – ${day(usage.periodEnd)}`
                : 'This period'}
            </p>
            <dl className='mt-5 divide-y border-t text-sm'>
              <Line label='Plan' value={billing.plan} />
              <Line
                label='AI included'
                value={
                  usage
                    ? `${money(usage.included.used, usage.currency)} of ${money(usage.included.limit, usage.currency)}`
                    : '–'
                }
              />
              <Line
                label='Renews'
                value={billing.renews ? day(billing.renews) : '–'}
              />
            </dl>
          </Card>
        )}
        <Card className='@container/billing-details min-w-0 gap-5 p-4 sm:p-6'>
          <Detail icon={Building2} label='Organisation' value={org ?? '–'} />
          <Detail
            icon={Mail}
            label='Billing email'
            value={billing.email ?? 'In the billing portal'}
          >
            {update('billing email')}
          </Detail>
          <Detail
            icon={CreditCard}
            label='Payment method'
            value={billing.card ?? 'In the billing portal'}
          >
            {update('payment method')}
          </Detail>
        </Card>
      </div>
      <Card className='min-w-0 gap-4 p-4 sm:p-6'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <h2 className='text-sm font-semibold text-strong'>Invoice history</h2>
          <Button
            variant='outline'
            size='sm'
            className='h-7 rounded-full px-2.5 text-xs'
            disabled={busy}
            onClick={() => manage()}
          >
            <ExternalLink className='size-3' /> Open billing portal
          </Button>
        </div>
        {boxes && (
          <div className='flex flex-wrap gap-2'>
            <span className='text-sm text-muted-foreground'>
              Pick the agent to open:
            </span>
            {boxes.map((b) => (
              <Button
                key={b.order_id}
                variant='outline'
                size='sm'
                disabled={busy}
                onClick={() => manage(b.order_id)}
              >
                {b.name ?? b.sku} <ExternalLink />
              </Button>
            ))}
          </div>
        )}
        {computers ? (
          <p className='text-sm text-muted-foreground'>
            Open the billing portal to view previous invoices and download PDFs.
          </p>
        ) : billing.invoices.length === 0 ? (
          <EmptyState item='gem' title='No invoice history yet'>
            Each invoice shows here, with its PDF.
          </EmptyState>
        ) : (
          <ul className='divide-y rounded-lg border text-sm'>
            {billing.invoices.map((inv) => (
              <li
                key={inv.id}
                className='flex items-center justify-between gap-3 px-4 py-2.5'
              >
                <span className='whitespace-nowrap'>{day(inv.date)}</span>
                <span className='min-w-0 flex-1 truncate text-muted-foreground'>
                  {inv.items}
                </span>
                <Button variant='ghost' size='sm' onClick={() => manage()}>
                  <FileText /> PDF
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {!computers && (
        <More label='Model settings'>
          <ModelSettings />
        </More>
      )}
    </div>
  )
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className='flex items-center justify-between gap-3 py-3'>
      <dt className='text-[11px] tracking-[0.08em] text-muted-foreground uppercase'>
        {label}
      </dt>
      <dd className='text-strong tabular-nums'>{value}</dd>
    </div>
  )
}

function Detail({
  icon: Icon,
  label,
  value,
  children,
}: {
  icon: React.ElementType
  label: string
  value: string
  children?: React.ReactNode
}) {
  return (
    <div className='grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 @2xs/billing-details:grid-cols-[auto_minmax(0,1fr)_auto]'>
      <Icon className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
      <div className='min-w-0'>
        <p className='text-sm text-muted-foreground'>{label}</p>
        <p className='text-sm wrap-anywhere text-strong'>{value}</p>
      </div>
      {children && (
        <div className='col-start-2 @2xs/billing-details:col-start-3 @2xs/billing-details:row-start-1'>
          {children}
        </div>
      )}
    </div>
  )
}
