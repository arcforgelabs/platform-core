import { useEffect, useState } from 'react'
import { Clock3, Server, Wallet } from 'lucide-react'
import { requestCreditAgent, type CreditOffer } from '@/lib/accounts-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CreditPacks } from '../usage/credit-packs'

const aud = new Intl.NumberFormat('en-AU', {
  style: 'currency',
  currency: 'AUD',
  currencyDisplay: 'code',
  maximumFractionDigits: 8,
})
function money(e8: number) {
  return aud.format(e8 / 1e8)
}

export function CreditCloud({
  initialName = '',
  offer,
  refresh,
}: {
  initialName?: string
  offer: CreditOffer
  refresh: () => void
}) {
  const [name, setName] = useState(initialName)
  const [backups, choose] = useState(false)
  const [pending, setPending] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [expired, expire] = useState(() => Date.now() >= offer.expires)
  useEffect(() => {
    const timeout = setTimeout(
      () => expire(true),
      Math.max(0, offer.expires - Date.now())
    )
    return () => clearTimeout(timeout)
  }, [offer.expires])
  const sent = offer.state === 'requested' || offer.state === 'claimed'
  const selected = sent ? offer.backups : backups
  const hourly = offer.hourlyE8 + (selected ? (offer.backupHourlyE8 ?? 0) : 0)
  const hold = Math.ceil((hourly * offer.minutes) / 60)
  const required = Math.max(1_000_000_000, hold)
  const enough = required <= offer.availableE8
  const valid = /^[a-zA-Z0-9][a-zA-Z0-9 -]{0,39}$/.test(name.trim())
  const ready =
    valid &&
    enough &&
    !expired &&
    !pending &&
    offer.state === 'offered' &&
    (!selected || offer.backupHourlyE8 !== null)
  async function submit() {
    if (!ready || Date.now() >= offer.expires) return
    setPending(true)
    try {
      const result = await requestCreditAgent(offer, name.trim(), selected)
      if (result.order_id !== offer.order || result.state !== 'requested')
        throw Error()
    } catch {
      setUncertain(true)
    }
    refresh()
  }
  return (
    <section className='mx-auto mt-8 max-w-lg space-y-5 rounded-2xl border bg-card p-6'>
      <header className='space-y-1'>
        <h2 className='text-xl font-semibold'>Pay as you go</h2>
        <p className='text-sm text-muted-foreground'>
          One real cloud server. Pay with credits. No monthly plan.
        </p>
      </header>
      <div className='space-y-3 rounded-xl bg-muted/50 p-4 text-sm'>
        <div className='flex items-center gap-2'>
          <Server className='size-4' aria-hidden />
          {offer.server}
        </div>
        <div className='flex items-center gap-2'>
          <Clock3 className='size-4' aria-hidden />
          Stops after {offer.minutes}{' '}
          {offer.minutes === 1 ? 'minute' : 'minutes'}
        </div>
        <div className='flex flex-wrap items-center gap-2'>
          <Wallet className='size-4' aria-hidden />
          Available credits{' '}
          <strong className='ms-auto tabular-nums'>
            {money(offer.availableE8)}
          </strong>
        </div>
      </div>
      {sent ? (
        <div role='status'>
          <h3 className='font-medium'>{offer.name}</h3>
          <p>
            {offer.state === 'requested'
              ? expired
                ? 'Order received. Contact support if the credit check has stalled.'
                : 'Checking credits for this order.'
              : 'Credits reserved. Waiting for the server.'}
          </p>
          <p>{selected ? 'Backups selected.' : 'Backups off.'}</p>
        </div>
      ) : (!pending && expired) || offer.state === 'expired' ? (
        <p role='alert'>
          This price has expired. Check for a new offer before ordering.
        </p>
      ) : (
        <form
          className='space-y-5'
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <div className='space-y-2'>
            <Label htmlFor='credit-name'>Agent name</Label>
            <Input
              id='credit-name'
              required
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={pending}
              aria-describedby='name-help'
            />
            <p id='name-help' className='text-sm text-muted-foreground'>
              Start with a letter or number. Spaces and hyphens are OK.
            </p>
          </div>
          <div className='space-y-2'>
            <label className='flex items-center gap-2 font-medium'>
              <input
                type='checkbox'
                checked={selected}
                disabled={offer.backupHourlyE8 === null || pending}
                onChange={(e) => choose(e.target.checked)}
              />{' '}
              Add backups{' '}
              {offer.backupHourlyE8 !== null &&
                ' · ' + money(offer.backupHourlyE8) + '/hr'}
            </label>
            <p className='text-sm text-muted-foreground'>
              {offer.backupHourlyE8 === null
                ? 'Backups are unavailable for this test. '
                : ''}
              {selected
                ? 'Includes a final backup before removal.'
                : 'Without backups, removing this server will erase its files and chats.'}
            </p>
          </div>
          <dl className='space-y-2 text-sm tabular-nums'>
            <div className='flex justify-between'>
              <dt>Server per hour</dt>
              <dd>{money(offer.hourlyE8)}</dd>
            </div>
            <div className='flex justify-between border-t pt-3 font-medium'>
              <dt>Credits to reserve</dt>
              <dd>{money(hold)}</dd>
            </div>
          </dl>
          {!enough && (
            <p role='alert'>
              You need {money(required - offer.availableE8)} more credit. After
              topping up, request a fresh quote.
            </p>
          )}
          {!enough && <CreditPacks accountId={offer.account} />}
          {pending ? (
            <div role='status'>
              <p>
                {uncertain
                  ? 'We could not confirm your order. Check status or contact support. Do not order again.'
                  : 'Checking your order…'}
              </p>
              <Button type='button' variant='outline' onClick={refresh}>
                Check status
              </Button>
            </div>
          ) : (
            <Button className='w-full' type='submit' disabled={!ready}>
              Reserve credits and create agent
            </Button>
          )}
        </form>
      )}
    </section>
  )
}
