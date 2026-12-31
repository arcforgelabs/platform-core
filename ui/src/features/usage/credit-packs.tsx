import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Loader2 } from 'lucide-react'
import { getJson, sendJson } from '@/lib/api'
import {
  purchaseQuote,
  quickAmounts,
  purchasePrefix,
} from '@/lib/credit-purchase'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

type Pack = { sku: string; label: string; price_cents: number }

export function CreditPacks({ accountId }: { accountId: string }) {
  const [selection, setSelection] = useState<string>()
  const [custom, setCustom] = useState('')
  const path = '/api/accounts/' + encodeURIComponent(accountId) + '/topups'
  const { data } = useQuery({
    queryKey: ['credit-packs', path],
    queryFn: () => getJson<{ packs: Pack[] }>(path),
    retry: false,
    gcTime: 0,
  })
  const checkout = useMutation({
    retry: false,
    mutationFn: async (sku: string) => {
      const { url } = await sendJson<{ url: string }>('POST', path, { sku })
      const destination = new URL(url)
      if (destination.origin !== 'https://checkout.stripe.com')
        throw new Error('Invalid checkout')
      return destination.href
    },
  })
  if (!data?.packs?.length) return null
  const selected =
    data.packs.find((pack) => pack.sku === selection) ?? data.packs[0]
  const flexible = data.packs.some((p) => p.sku === purchasePrefix + '5000')
  const money = (cents: number) => 'A$' + (cents / 100).toFixed(2)
  const customMode = selection === 'custom'
  const valid = /^\d{1,6}(?:\.\d{1,2})?$/.test(custom)
  const amount = customMode
    ? valid
      ? Math.round(Number(custom) * 100)
      : 0
    : Number(selection ?? 5000)
  const quote = flexible ? purchaseQuote(amount) : null
  const choose = (value: string) => {
    setSelection(value)
    checkout.reset()
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          setSelection(undefined)
          setCustom('')
          if (!checkout.isPending) checkout.reset()
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size='sm' className='rounded-full'>
          Add credits
        </Button>
      </DialogTrigger>
      <DialogContent className='gap-5 rounded-3xl sm:max-w-[420px]'>
        <DialogHeader className='text-left'>
          <DialogTitle className='text-xl'>Add credits</DialogTitle>
          <DialogDescription>
            One-time top-up for your organisation.
          </DialogDescription>
        </DialogHeader>
        {flexible ? (
          <>
            <fieldset
              disabled={checkout.isPending}
              className='min-w-0 space-y-3'
            >
              <legend className='sr-only'>Credit amount</legend>
              <div className='grid grid-cols-4 gap-1.5'>
                {[...quickAmounts.map(String), 'custom'].map((value) => (
                  <Button
                    key={value}
                    variant='outline'
                    className='px-1 aria-pressed:border-primary aria-pressed:bg-primary/10'
                    aria-pressed={(selection ?? '5000') === value}
                    onClick={() => choose(value)}
                  >
                    {value === 'custom' ? 'Custom' : '$' + Number(value) / 100}
                  </Button>
                ))}
              </div>
              {customMode && (
                <div className='space-y-1.5'>
                  <Input
                    autoFocus
                    aria-label='Custom amount in AUD'
                    aria-describedby='amount-help'
                    inputMode='decimal'
                    value={custom}
                    placeholder='Amount in AUD'
                    onChange={(e) => {
                      setCustom(e.target.value)
                      checkout.reset()
                    }}
                  />
                  <p id='amount-help' className='text-xs text-muted-foreground'>
                    {custom && !quote
                      ? 'Enter a valid amount of at least A$5 with up to two decimal places.'
                      : 'Minimum A$5'}
                  </p>
                </div>
              )}
            </fieldset>
            <dl className='space-y-3 text-sm tabular-nums'>
              <div className='flex justify-between'>
                <dt>Credits added</dt>
                <dd>{quote ? money(quote.amount) : '—'}</dd>
              </div>
              <div className='flex justify-between text-muted-foreground'>
                <dt>Service fee{quote ? ' (' + quote.percent + '%)' : ''}</dt>
                <dd>{quote ? money(quote.fee) : '—'}</dd>
              </div>
              <div className='flex justify-between border-t pt-3 font-semibold'>
                <dt>Total before tax</dt>
                <dd>{quote ? money(quote.subtotal) : '—'}</dd>
              </div>
            </dl>
          </>
        ) : (
          <div className='grid gap-2'>
            {data.packs.map((pack) => (
              <Button
                key={pack.sku}
                variant='outline'
                aria-pressed={selected.sku === pack.sku}
                className='h-auto justify-between py-3 text-start whitespace-normal aria-pressed:border-primary'
                disabled={checkout.isPending}
                onClick={() => choose(pack.sku)}
              >
                {pack.label}
                <span>{money(pack.price_cents)}</span>
              </Button>
            ))}
          </div>
        )}
        <div className='space-y-3'>
          <Button
            className='h-11 w-full rounded-full'
            disabled={checkout.isPending || (flexible && !quote)}
            onClick={() =>
              checkout.mutate(quote?.sku ?? selected.sku, {
                onSuccess: (url) => window.location.assign(url),
              })
            }
          >
            {checkout.isPending ? (
              <>
                <Loader2 className='motion-safe:animate-spin' />
                Opening checkout…
              </>
            ) : (
              <>
                Continue to Stripe <ArrowUpRight />
              </>
            )}
          </Button>
          <p className='flex items-center justify-center gap-1.5 text-xs text-muted-foreground'>
            Stripe confirms tax and the final total before payment.
          </p>
        </div>
        {checkout.isError && (
          <p role='alert'>Could not open checkout. Please try again.</p>
        )}
      </DialogContent>
    </Dialog>
  )
}
