import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { startPrepaid, type PrepaidOffer } from '@/lib/accounts-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const aud = new Intl.NumberFormat('en-AU', {
  style: 'currency',
  currency: 'AUD',
  currencyDisplay: 'code',
  maximumFractionDigits: 8,
})
export function PrepaidCloud({
  account,
  offer,
  initialName = '',
}: {
  account: string
  offer: PrepaidOffer
  initialName?: string
}) {
  const [name, setName] = useState(initialName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  if (
    offer.account !== account ||
    !Number.isSafeInteger(offer.hourlyE8) ||
    offer.hourlyE8 <= 0 ||
    !Number.isSafeInteger(offer.holdE8) ||
    offer.holdE8 < offer.hourlyE8 ||
    !Number.isSafeInteger(offer.expires) ||
    !offer.order
  )
    return <p role='alert'>This quote is unavailable.</p>
  const retry = offer.state === 'recover' || offer.state === 'resume'
  const active = offer.state === 'offer' || retry
  const selected = retry ? (offer.name ?? '') : name.trim()
  const validName = /^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$/.test(selected)
  async function pay() {
    if (!active || busy || !validName) return
    if (
      Date.now() + (offer.state === 'resume' ? 15 : 46) * 60000 >
      offer.expires
    ) {
      setError(true)
      return
    }
    setBusy(true)
    try {
      const result = await startPrepaid(account, offer.order, selected)
      const target = new URL(result.url)
      if (
        result.order_id !== offer.order ||
        target.origin !== 'https://checkout.stripe.com' ||
        target.username ||
        target.password
      )
        throw Error()
      window.location.assign(target.href)
    } catch {
      setError(true)
    }
  }
  return (
    <section className='mx-auto mt-8 max-w-lg space-y-5 rounded-2xl border bg-card p-6'>
      <p className='text-sm font-medium text-muted-foreground'>
        Stripe test payment · Real cloud server
      </p>
      <h2 className='text-xl font-semibold'>{offer.name || 'Pay as you go'}</h2>
      {active ? (
        <form
          className='space-y-5'
          onSubmit={(e) => {
            e.preventDefault()
            void pay()
          }}
        >
          <div className='space-y-2'>
            <Label htmlFor='cloud-name'>Agent name</Label>
            <Input
              id='cloud-name'
              required
              maxLength={40}
              value={retry ? selected : name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy || retry}
              aria-invalid={!!selected && !validName}
              aria-describedby='cloud-name-help'
            />
            <p id='cloud-name-help' className='text-sm text-muted-foreground'>
              Start with a letter or number. Use up to 40 characters from A-Z,
              a-z, 0-9, spaces and hyphens.
            </p>
          </div>
          <dl className='space-y-2 text-sm'>
            <div className='flex justify-between'>
              <dt>One-time top-up</dt>
              <dd>A$20.00</dd>
            </div>
            <div className='flex justify-between'>
              <dt>Cloud compute per hour</dt>
              <dd>{aud.format(offer.hourlyE8 / 1e8)}</dd>
            </div>
            <div className='flex justify-between'>
              <dt>Initial credit hold</dt>
              <dd>{aud.format(offer.holdE8 / 1e8)}</dd>
            </div>
          </dl>
          <p className='text-sm text-muted-foreground'>
            The top-up includes any tax. If GST is A$1.82, you get A$18.18 in
            credits. AI usage also comes out of your balance.
          </p>
          <p className='text-sm'>
            After Stripe confirms payment and your credits arrive, setup starts
            automatically. No subscription.
          </p>
          {error ? (
            <p role='alert'>
              We could not confirm checkout. Refresh to check this order before
              trying again.
            </p>
          ) : (
            <Button className='w-full' disabled={busy || !validName}>
              {busy
                ? 'Opening Stripe…'
                : retry
                  ? 'Check and resume checkout'
                  : 'Pay A$20 in Stripe test mode'}
            </Button>
          )}
        </form>
      ) : (
        <div role='status' className='space-y-3'>
          {offer.creditedCents != null && (
            <p>Credits added · {aud.format(offer.creditedCents / 100)}</p>
          )}
          {offer.state === 'pending' ? (
            <p>
              Waiting for payment and credits. Keep this page open. You do not
              need to pay again.
            </p>
          ) : offer.state === 'building' ? (
            <p>
              Setting up your cloud agent
              {offer.stage ? ' · Step ' + offer.stage + ' of 9' : '…'}
            </p>
          ) : offer.state === 'ready' ? (
            <Link className='underline' to='/agents' search={{ account }}>
              Open Agents
            </Link>
          ) : (
            <p>
              Setup is on hold. Check your order before starting another
              payment.
            </p>
          )}
        </div>
      )}
    </section>
  )
}
