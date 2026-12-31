import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { CheckIcon } from 'lucide-react'
import {
  AccountError,
  type Product,
  startOrder,
  useProducts,
} from '@/lib/accounts-api'
import { ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { COAST_PALETTE, paintCoast, type CoastOption } from './coast-plan-art'
import { CreditCloud } from './credit-cloud'
import { PrepaidCloud } from './prepaid-cloud'
import { readPurchaseIntent, readPurchaseSelection } from './purchase-intent'
import { AgentCard, PurchaseSteps, StartingPoint } from './purchase-steps'

// A$ with cents only when there are cents: A$865, A$951.50.
function aud(v: number) {
  return (
    'A$' +
    v.toLocaleString('en-AU', {
      minimumFractionDigits: Number.isInteger(v) ? 0 : 2,
      maximumFractionDigits: 2,
    })
  )
}

// The total with GST, in small print under the price (16 Nov 2026:
// put the offer and the spend in front of the buyer, fairly; 17 Nov 2026:
// fewer words, so the buyer can scan the plan).
function gstLine(p: Product) {
  const gst = p.gst_percent ?? 0
  if (p.price_aud_month == null || !gst) return ''
  const total = aud(Math.round(p.price_aud_month * (100 + gst)) / 100)
  return p.gst_australia_only
    ? `${total}/mo with GST in Australia. No GST outside Australia.`
    : `${total}/mo with GST.`
}

const TERMS = 'https://arcforge.au/terms'

// The Owner buys a box for one account. With no account, this is the first
// box, and the person names the account too: the account is made when the
// first payment lands. The buyer can choose the agent's name or let the
// Worker pick one.
export function BuyBox({
  account,
  agentName,
  setAgentName,
}: {
  account?: string
  agentName: string
  setAgentName: (name: string) => void
}) {
  const navigate = useNavigate()
  const products = useProducts(account)
  const [saved] = useState(() => readPurchaseSelection(account))
  const [planning, setPlanning] = useState(Boolean(saved?.sku))
  const [picked, setPicked] = useState(saved?.sku ?? '')
  const [name, setName] = useState(saved?.accountName ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Only plans whose buy button works are listed (16 Nov 2026:
  // the console matches the pricing page; other plans are "Notify me" there).
  if (account && products.data?.credit) {
    const offer = products.data.credit
    return offer.account === account ? (
      <CreditCloud
        key={offer.quote}
        offer={offer}
        refresh={() => void products.refetch()}
      />
    ) : (
      <p role='alert'>Check your account and refresh.</p>
    )
  }
  if (account && products.data?.prepaid)
    return (
      <PrepaidCloud
        key={account}
        account={account}
        offer={products.data.prepaid}
      />
    )
  const list = (products.data?.products ?? []).filter(
    (p) => p.on_sale !== false
  )
  // A fresh checkout preselects the sole plan. The buyer explicitly chooses
  // any replacement for a retired plan from a saved checkout.
  const sku = list.some((p) => p.sku === picked)
    ? picked
    : list.length === 1 && !saved?.sku
      ? list[0].sku
      : ''
  const priced = list.some((p) => p.price_aud_month != null)
  const canResume =
    saved?.sku && products.isSuccess && !list.some((p) => p.sku === saved.sku)
  const notConnected =
    products.error instanceof ApiError && products.error.status === 404

  async function pay(resume = false) {
    setError('')
    setBusy(true)
    try {
      // Store only the purchase intent/UUID, never a Stripe client secret.
      // A lost admission response and a reload reuse this same request.
      const order =
        resume && saved ? saved : { sku, accountName: name, agentName }
      const chosenName = order.agentName.trim()
      const selection = JSON.stringify([
        account ?? null,
        order.sku,
        account ? null : order.accountName.trim(),
        ...(chosenName ? [chosenName] : []),
      ])
      const previous = readPurchaseIntent()
      if (resume && previous?.selection !== selection)
        throw new AccountError(409, 'This checkout is no longer available.')
      const intent =
        previous?.selection === selection
          ? previous
          : { selection, request: crypto.randomUUID() }
      sessionStorage.setItem('purchase-intent', JSON.stringify(intent))
      const { order_id } = intent.order_id
        ? { order_id: intent.order_id }
        : await startOrder(account, {
            sku: order.sku,
            ...(!account ? { account_name: order.accountName } : {}),
            ...(chosenName ? { agent_name: chosenName } : {}),
            request_id: intent.request,
          })
      // Acknowledged admission survives a failed navigation. Do not replace a
      // different purchase started while this response was in flight.
      if (readPurchaseIntent()?.request === intent.request)
        sessionStorage.setItem(
          'purchase-intent',
          JSON.stringify({ ...intent, order_id })
        )
      await navigate({
        to: '/purchase/$order',
        params: { order: order_id },
        search: { account },
      })
    } catch (err) {
      setError(
        err instanceof AccountError
          ? err.message
          : 'Could not start the payment. Try again.'
      )
      setBusy(false)
    }
  }

  return (
    <div className='mt-7'>
      <form
        className='flex w-full flex-col gap-5'
        onSubmit={(e) => {
          e.preventDefault()
          if (!planning) {
            setPlanning(true)
            return
          }
          if (sku && !busy) void pay()
        }}
      >
        <PurchaseSteps step={Number(planning)} />
        {notConnected ? (
          <p className='text-sm text-muted-foreground'>
            Buying is not connected yet.
          </p>
        ) : products.error ? (
          <p className='text-sm text-destructive' role='alert'>
            {products.error instanceof ApiError && products.error.status === 403
              ? 'Only an account owner can create an agent.'
              : 'Could not load the plans. Try again.'}
          </p>
        ) : (
          <>
            <div className='grid items-start gap-6 md:grid-cols-[minmax(15rem,1fr)_2fr]'>
              <AgentCard agentName={agentName} setAgentName={setAgentName}>
                {' '}
                {!account && (
                  <div className='flex flex-col gap-2'>
                    {/* The business or team, not the person (25 Nov
                    2026): it is the organisation's name everywhere. */}
                    <Label htmlFor='account-name'>Organisation name</Label>
                    <Input
                      id='account-name'
                      value={name}
                      maxLength={60}
                      required
                      placeholder='Your business or team'
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                )}
              </AgentCard>{' '}
              {!planning ? (
                <StartingPoint disabled={!account && !name.trim()} />
              ) : (
                <div className='space-y-4'>
                  <h2 className='text-lg font-medium'>Choose a plan</h2>
                  <fieldset className='grid gap-3 lg:grid-cols-2'>
                    <legend className='sr-only'>Plan</legend>
                    {list.map((p) => (
                      <label
                        key={p.sku}
                        className='flex cursor-pointer flex-col gap-3 rounded-lg border p-4 text-sm has-checked:border-primary has-checked:ring-1 has-checked:ring-primary'
                      >
                        <PlanArt
                          art={
                            p.sku === 'ultra'
                              ? 'cluster'
                              : p.sku === 'team'
                                ? 'large'
                                : 'small'
                          }
                        />
                        <span className='flex items-center justify-between gap-3'>
                          <span
                            id={`plan-${p.sku}`}
                            className='text-base font-semibold'
                          >
                            {p.label}
                          </span>
                          <input
                            type='radio'
                            name='sku'
                            value={p.sku}
                            checked={sku === p.sku}
                            onChange={() => setPicked(p.sku)}
                            aria-labelledby={`plan-${p.sku}`}
                            aria-describedby={`plan-${p.sku}-terms`}
                            className='accent-primary'
                          />
                        </span>
                        <span
                          id={`plan-${p.sku}-terms`}
                          className='flex flex-col gap-3'
                        >
                          {p.price_aud_month != null && (
                            <span className='block'>
                              <span className='text-2xl font-semibold tracking-tight'>
                                {aud(p.price_aud_month)}
                              </span>
                              <span className='text-muted-foreground'>
                                /mo{p.gst_percent ? ' + GST' : ''}
                              </span>
                            </span>
                          )}{' '}
                          <span className='flex flex-col gap-1.5'>
                            {[
                              p.summary?.replace(/\.$/, ''),
                              p.ai_allowance && 'Monthly AI allowance included',
                              p.cancel_anytime && 'Cancel any time',
                            ]
                              .filter(Boolean)
                              .map((point) => (
                                <span
                                  key={String(point)}
                                  className='flex gap-2'
                                >
                                  <CheckIcon
                                    aria-hidden
                                    className='mt-0.5 size-4 shrink-0 text-primary'
                                  />
                                  {point}{' '}
                                </span>
                              ))}
                          </span>{' '}
                          {(gstLine(p) || p.ai_allowance) && (
                            <span className='block text-xs text-muted-foreground'>
                              {gstLine(p)}
                              {p.ai_allowance &&
                                ' AI use stops when the allowance is used up.'}
                            </span>
                          )}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                  {error && (
                    <p className='text-sm text-destructive' role='alert'>
                      {error}
                    </p>
                  )}
                  <div className='flex flex-wrap justify-between gap-3'>
                    <Button
                      type='button'
                      variant='outline'
                      disabled={busy}
                      onClick={() => {
                        setPlanning(false)
                        setError('')
                      }}
                    >
                      Back
                    </Button>
                    <Button
                      type='submit'
                      disabled={busy || !sku || (!account && !name.trim())}
                    >
                      Continue to payment
                    </Button>
                  </div>{' '}
                  {canResume && (
                    <Button
                      type='button'
                      variant='outline'
                      disabled={busy}
                      onClick={() => void pay(true)}
                    >
                      Resume previous checkout
                    </Button>
                  )}
                  {priced && (
                    <p className='text-center text-xs text-muted-foreground'>
                      Billed monthly. By continuing you agree to the{' '}
                      <a
                        href={TERMS}
                        target='_blank'
                        rel='noreferrer'
                        className='underline underline-offset-2 hover:text-foreground'
                      >
                        Terms
                      </a>
                      .
                    </p>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </form>
    </div>
  )
}

export function PlanArt({ art }: { art: CoastOption }) {
  const pixels: React.ReactNode[] = []
  paintCoast(art, (x, y, width, height, ink) =>
    pixels.push(
      <rect
        key={pixels.length}
        x={x}
        y={y}
        width={width}
        height={height}
        fill={COAST_PALETTE[ink]}
      />
    )
  )
  return (
    <svg
      viewBox='0 0 40 28'
      aria-hidden='true'
      shapeRendering='crispEdges'
      className='mx-auto h-24 w-32 shrink-0 max-sm:h-16 max-sm:w-20'
    >
      {pixels}
    </svg>
  )
}
