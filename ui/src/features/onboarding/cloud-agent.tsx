import { useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, Cpu, Wallet } from 'lucide-react'
import { useProducts } from '@/lib/accounts-api'
import { getJson, useMe, ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingValue } from '@/components/ui/skeleton'
import { CreditPacks } from '../usage/credit-packs'
import { CreditCloud } from './credit-cloud'
import type { Identity } from './new-agent'
import { PrepaidCloud } from './prepaid-cloud'

type Snapshot = {
  state: string
  accountId: string
  currency: string
  asOf: number
  expiresAt: number
  revision: string
}
type PurchaseOptions = {
  presetsCents: number[]
  minimumCents: number
  maximumCents: number
  feeBps: number
}
type Funding = Snapshot & {
  checkout?: 'sandbox'
  purchaseOptions?: PurchaseOptions
  prepaidE8: number
  heldE8: number
  settledNotPostedE8: number
  availableE8: number
}
type Rate = Snapshot & {
  unit: string
  sku: string
  region: string
  monthlyHours: number
  hourlyE8: number
  minimumHoldE8: number
  supplierPriceVersion: string
  fxVersion: string
}
const aud = (n: number) =>
  'A$' +
  (n / 100).toLocaleString('en-AU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
const exactAud = (e8: number) =>
  'A$' +
  (e8 / 100000000).toLocaleString('en-AU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
  })
function useSnapshot<T extends Snapshot>(account: string, kind: string) {
  const query = useQuery({
    queryKey: ['credit-preview', kind, account],
    queryFn: () =>
      getJson<T>(
        '/api/accounts/' + encodeURIComponent(account) + '/billing/' + kind
      ),
    retry: false,
    gcTime: 0,
    refetchInterval: 20000,
  })
  const d = query.data
  const [clock, tick] = useState(Date.now)
  useEffect(() => {
    if (!d || !Number.isSafeInteger(d.expiresAt) || d.expiresAt <= Date.now())
      return
    const timer = setTimeout(
      () => tick(Date.now()),
      Math.min(2147483647, d.expiresAt - Date.now() + 1)
    )
    return () => clearTimeout(timer)
  }, [d])
  const now = Math.max(clock, query.dataUpdatedAt)
  const valid =
    !query.isError &&
    d?.accountId === account &&
    d.currency === 'AUD' &&
    d.revision &&
    Number.isSafeInteger(d.asOf) &&
    Number.isSafeInteger(d.expiresAt) &&
    d.asOf <= now &&
    now < d.expiresAt
  return {
    data: valid ? d : undefined,
    loading: query.isPending,
    denied: query.error instanceof ApiError && query.error.status === 403,
  }
}

function validOptions(o?: PurchaseOptions): o is PurchaseOptions {
  return (
    !!o &&
    Number.isSafeInteger(o.minimumCents) &&
    o.minimumCents > 0 &&
    Number.isSafeInteger(o.maximumCents) &&
    o.maximumCents >= o.minimumCents &&
    Number.isSafeInteger(o.feeBps) &&
    o.feeBps >= 0 &&
    o.feeBps <= 10000 &&
    Number.isSafeInteger(o.maximumCents * 10000) &&
    Array.isArray(o.presetsCents) &&
    new Set(o.presetsCents).size === o.presetsCents.length &&
    o.presetsCents.every(
      (n) =>
        Number.isSafeInteger(n) && n >= o.minimumCents && n <= o.maximumCents
    )
  )
}

function FundingOptions({ options }: { options: PurchaseOptions }) {
  const [custom, setCustom] = useState(false)
  const [value, setValue] = useState('')
  const [whole, fraction = ''] = value.split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  const valid =
    /^(0|[1-9][0-9]*)(\.[0-9]{1,2})?$/.test(value) &&
    Number.isSafeInteger(cents) &&
    cents >= options.minimumCents &&
    cents <= options.maximumCents
  const fee = Math.round((cents * options.feeBps) / 10000)
  const quote = valid
    ? { credits: cents, fee, subtotal: cents + fee }
    : undefined
  return (
    <div className='mt-5 grid gap-4 border-t pt-4 text-sm'>
      <fieldset className='min-w-0'>
        <legend className='mb-2 font-medium'>Credits to add</legend>
        <div className='grid grid-cols-2 gap-2 @md:grid-cols-4'>
          {options.presetsCents.map((n) => (
            <Button
              key={n}
              variant='outline'
              className='aria-pressed:border-primary aria-pressed:bg-primary/10'
              aria-pressed={!custom && cents === n}
              onClick={() => {
                setCustom(false)
                setValue(String(n / 100))
              }}
            >
              {aud(n).replace(/\.00$/, '')}
            </Button>
          ))}
          <Button
            variant='outline'
            className='aria-pressed:border-primary aria-pressed:bg-primary/10'
            aria-pressed={custom}
            onClick={() => {
              setCustom(true)
              setValue('')
            }}
          >
            Custom
          </Button>
        </div>
      </fieldset>
      {custom && (
        <div className='grid gap-2'>
          <Label htmlFor='credit-amount'>
            Amount in AUD · minimum {aud(options.minimumCents)}
          </Label>
          <Input
            id='credit-amount'
            inputMode='decimal'
            maxLength={
              String(Math.floor(options.maximumCents / 100)).length + 3
            }
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={Boolean(value && !quote)}
          />
          {value && !quote && (
            <p role='alert'>
              Enter {aud(options.minimumCents)} to {aud(options.maximumCents)}{' '}
              with up to two decimal places.
            </p>
          )}
        </div>
      )}
      {quote && (
        <dl className='grid gap-2 tabular-nums' aria-live='polite'>
          {[
            ['Credits', quote.credits],
            [`Service fee (${options.feeBps / 100}%)`, quote.fee],
            ['Total before tax', quote.subtotal],
          ].map(([label, n]) => (
            <div
              key={label}
              className='flex justify-between gap-2 last:border-t last:pt-2 last:font-medium'
            >
              <dt>{label}</dt>
              <dd>{aud(Number(n))}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

export function Credits({
  account,
  compact,
  children,
}: {
  account: string
  children?: React.ReactNode
  compact?: boolean
}) {
  const { data: b, loading, denied } = useSnapshot<Funding>(account, 'funding')
  if (denied)
    return <p role='status'>Only the organisation owner can view credits.</p>
  const valid =
    b?.state === 'verified' &&
    [b.prepaidE8, b.heldE8, b.settledNotPostedE8, b.availableE8].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    ) &&
    b.prepaidE8 - b.heldE8 - b.settledNotPostedE8 === b.availableE8
  return (
    <div className='@container rounded-xl bg-card p-5'>
      <div className='flex flex-wrap items-center justify-between gap-4'>
        <div>
          <h2 className='flex items-center gap-2 text-sm text-muted-foreground'>
            <Wallet className='size-4' />
            <span>Available credits</span>
          </h2>
          <p className='mt-1 text-2xl font-semibold tabular-nums'>
            {valid ? (
              exactAud(b.availableE8)
            ) : loading ? (
              <LoadingValue />
            ) : b?.state === 'pending' ? (
              'Pending'
            ) : (
              'Unavailable'
            )}
          </p>
          {valid && b.heldE8 > 0 && <p>Reserved {exactAud(b.heldE8)}</p>}
          {valid && b.settledNotPostedE8 > 0 && (
            <p>Awaiting posting {exactAud(b.settledNotPostedE8)}</p>
          )}
        </div>
        {compact && valid && validOptions(b.purchaseOptions) && (
          <Dialog>
            <DialogTrigger asChild>
              <Button size='sm' className='rounded-full' variant='default'>
                Add credits
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogTitle>Add credits</DialogTitle>
              <p className='text-sm text-muted-foreground'>
                Local estimate only. Checkout is disabled in this preview.
              </p>
              <FundingOptions options={b.purchaseOptions} />
            </DialogContent>
          </Dialog>
        )}
      </div>
      {b?.checkout === 'sandbox' ? (
        <p className='mt-3 text-xs text-muted-foreground'>
          Stripe and Metronome sandbox.{' '}
          <Link to='/billing' search={{ account }} className='underline'>
            Manage credits
          </Link>
        </p>
      ) : (
        children
      )}
      {!compact && valid && validOptions(b.purchaseOptions) && (
        <FundingOptions options={b.purchaseOptions} />
      )}
    </div>
  )
}
function Estimate({ account }: { account: string }) {
  const { data: r, loading } = useSnapshot<Rate>(account, 'compute-estimate')
  const valid =
    r?.state === 'quoted' &&
    r.unit === 'hour' &&
    r.region &&
    r.sku &&
    r.supplierPriceVersion &&
    r.fxVersion &&
    Number.isSafeInteger(r.hourlyE8) &&
    r.hourlyE8 > 0 &&
    Number.isSafeInteger(r.monthlyHours) &&
    r.monthlyHours > 0 &&
    Number.isSafeInteger(r.hourlyE8 * r.monthlyHours) &&
    Number.isSafeInteger(r.minimumHoldE8) &&
    r.minimumHoldE8 >= 0
  return (
    <div className='rounded-xl border bg-card p-5'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='flex items-center gap-2 font-medium'>
          <Cpu className='size-4' />
          Cloud compute
        </h2>
      </div>
      <div className='my-4 flex flex-wrap items-baseline justify-between gap-2 border-y py-4 text-sm'>
        <span>Estimated monthly cost</span>
        <span className='text-lg font-medium'>
          {valid ? (
            aud((r.hourlyE8 * r.monthlyHours) / 1e6)
          ) : loading ? (
            <LoadingValue />
          ) : (
            'Unavailable'
          )}
        </span>
      </div>
      <p className='text-sm text-muted-foreground'>
        {valid
          ? `Based on ${r.monthlyHours} hours of compute. Actual usage may vary.`
          : 'A current compute rate is needed to estimate this agent’s monthly cost.'}
      </p>
    </div>
  )
}

function PaygCloud({ account, draft }: { account: string; draft: Identity }) {
  const offers = useProducts(account, !useMe().data?.localStaging)
  const { data: b, loading } = useSnapshot<Funding>(account, 'funding')
  const offer = offers.data?.credit
  const prepaid = offers.data?.prepaid
  if (offer?.account === account)
    return (
      <CreditCloud
        key={offer.quote}
        offer={offer}
        initialName={draft.name}
        refresh={() => void offers.refetch()}
      />
    )
  if (prepaid?.account === account)
    return (
      <PrepaidCloud
        key={prepaid.order}
        account={account}
        offer={prepaid}
        initialName={draft.name}
      />
    )
  const verified =
    b?.state === 'verified' &&
    [b.prepaidE8, b.heldE8, b.settledNotPostedE8, b.availableE8].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    ) &&
    b.prepaidE8 - b.heldE8 - b.settledNotPostedE8 === b.availableE8
  return (
    <section className='grid gap-4 rounded-2xl border bg-card p-5'>
      <h2 className='flex items-center gap-2 font-semibold'>
        <Wallet className='size-5' />
        Pay as you go
      </h2>
      <p className='text-sm text-muted-foreground'>
        A$10 in available credit is required to start. We’ll flag a low balance
        at A$5.
      </p>
      {loading || offers.isLoading ? (
        <LoadingValue />
      ) : verified ? (
        <>
          <div className='flex items-center justify-between border-t pt-4 text-sm'>
            Available credit<strong>{aud(b.availableE8 / 1e6)}</strong>
          </div>
          {b.availableE8 < 1e9 ? (
            <div className='flex flex-wrap items-center justify-between gap-3'>
              <p className='text-sm'>
                Add at least {aud(Math.ceil((1e9 - b.availableE8) / 1e6))} by
                card.
              </p>
              <CreditPacks accountId={account} />
            </div>
          ) : (
            <p role='status' className='text-sm'>
              You have enough credit. Cloud provisioning isn’t available for
              this account yet.
            </p>
          )}
        </>
      ) : (
        <p role='status'>Available credit couldn’t be verified.</p>
      )}
      <Link to='/usage' search={{ account }} className='text-sm underline'>
        View usage and credits
      </Link>
    </section>
  )
}
export function CloudAgent({
  payg,
  templateReview,
  draft,
  edit,
  account,
  name,
}: {
  account: string
  name?: string
  payg?: boolean
  templateReview?: React.ReactNode
  draft: Identity
  edit: () => void
}) {
  return (
    <div className='mt-7 grid items-start gap-5 md:grid-cols-[minmax(15rem,2fr)_3fr]'>
      <div className='space-y-5 rounded-xl border bg-card p-5'>
        <div className='flex items-center gap-4'>
          <img
            className='size-14'
            src={draft.avatar || '/lobsterdex/crimson.svg'}
            alt=''
          />
          <div className='min-w-0'>
            <h2 className='truncate font-semibold'>{draft.name}</h2>
            <p className='truncate text-sm text-muted-foreground'>{name}</p>
          </div>
        </div>
        <div className='grid gap-2'>
          {draft.template && (
            <p className='text-sm text-muted-foreground'>
              {draft.template.name}
            </p>
          )}
          {payg && draft.avatar && (
            <p className='text-xs text-muted-foreground'>
              Avatar preview only. Set the saved portrait in Agents after setup.
            </p>
          )}
          <Button variant='outline' onClick={edit}>
            Edit identity
          </Button>
        </div>
      </div>
      {templateReview ??
        (payg ? (
          <PaygCloud account={account} draft={draft} />
        ) : (
          <div className='grid gap-4'>
            <Estimate account={account} />
            <Credits key={account} account={account} />
            <div className='flex flex-wrap items-center justify-between gap-3'>
              <Link
                to='/usage'
                search={{ account }}
                className='inline-flex w-fit items-center gap-1 text-sm font-medium hover:underline'
              >
                View usage and credits
                <ArrowUpRight className='size-4' />
              </Link>
              <Button disabled>Create agent</Button>
            </div>
          </div>
        ))}
    </div>
  )
}
