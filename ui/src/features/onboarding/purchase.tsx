import { useEffect, useRef, useState } from 'react'
import type { StripeEmbeddedCheckout } from '@stripe/stripe-js'
import { loadStripe } from '@stripe/stripe-js/pure'
import {
  AccountError,
  resumeOrder,
  usePurchaseStatus,
} from '@/lib/accounts-api'
import { Button } from '@/components/ui/button'
import { LoadingItems } from '@/components/ui/skeleton'
import { readPurchaseIntent } from './purchase-intent'

// No Query cache, storage, URL or telemetry receives a client secret. The
// authenticated POST is the only source; a callback never confirms payment.
export function Purchase({
  order,
  account,
}: {
  order: string
  account?: string
}) {
  const status = usePurchaseStatus(order, account)
  const { refetch } = status
  useEffect(() => {
    // Only server-confirmed payment finishes this intent. Stripe completion,
    // pending/failure and a different order's page must retain it for recovery.
    if (
      status.data?.status === 'confirmed' &&
      readPurchaseIntent()?.order_id === order
    )
      sessionStorage.removeItem('purchase-intent')
  }, [status.data?.status, order])
  const mount = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [state, setState] = useState('loading')
  const [hosted, setHosted] = useState('')
  useEffect(() => {
    let disposed = false
    let page: StripeEmbeddedCheckout | undefined
    let completed = false
    async function open() {
      try {
        const session = await resumeOrder(order, account)
        if (disposed) return
        setState(session.state)
        if (session.state === 'hosted') {
          // Stripe's own payment page (17 Nov 2026). Stripe sends
          // the buyer back to this order page when the payment is done.
          setHosted(session.url)
          window.location.assign(session.url)
          return
        }
        if (session.state !== 'embedded') {
          void refetch()
          return
        }
        const stripe = await loadStripe(session.publishable_key)
        if (disposed) return
        if (!stripe) throw new Error('Stripe.js unavailable')
        page = await stripe.createEmbeddedCheckoutPage({
          fetchClientSecret: async () => session.client_secret,
          onComplete: () => {
            if (disposed) return
            completed = true
            page?.destroy()
            page = undefined
            setState('complete')
            void refetch()
          },
        })
        if (disposed || completed) {
          page.destroy()
          return
        }
        if (mount.current) page.mount(mount.current)
      } catch (e) {
        if (!disposed)
          setError(
            e instanceof AccountError
              ? e.message
              : 'Payment could not be loaded. Resume this order; do not start another purchase.'
          )
      }
    }
    void open()
    return () => {
      disposed = true
      page?.destroy()
    }
  }, [order, account, attempt, refetch])
  const payment =
    status.data?.status === 'confirmed'
      ? 'Payment confirmed.'
      : status.data?.status === 'failure'
        ? 'Payment needs attention. Check this order before trying again.'
        : 'Payment not confirmed yet.'
  const setup =
    status.data?.setup === 'ready'
      ? 'Setup ready.'
      : status.data?.setup === 'in_progress'
        ? 'Setup in progress.'
        : status.data?.setup === 'stopped'
          ? 'Setup stopped. Contact support with your order reference.'
          : 'Setup pending.'
  return (
    <main id='content' className='mx-auto w-full max-w-4xl p-4 sm:p-8'>
      <h1 className='text-xl font-semibold'>Your agent order</h1>
      {state !== 'complete' && state !== 'expired' && (
        <p className='my-2 text-sm'>
          Review the plan, discount and GST in the payment summary before
          confirming. The plan is billed each month until you cancel. Your bank
          may ask you to authenticate.
        </p>
      )}
      <p role='status'>
        {payment} {setup}
      </p>
      {status.error && (
        <p role='alert'>
          Could not read payment status. Reload this order to check.
        </p>
      )}
      {status.data?.account_id && !account && (
        <p>Open the link sent to your email to finish your account.</p>
      )}
      {state === 'expired' && (
        <p>
          This checkout expired. Contact support before starting another
          purchase.
        </p>
      )}
      {state === 'loading' && !error && (
        <LoadingItems label='Loading payment…' />
      )}
      {hosted && (
        <p>
          Opening the Stripe payment page.{' '}
          <a
            href={hosted}
            referrerPolicy='no-referrer'
            className='underline underline-offset-2'
          >
            Continue to payment
          </a>
        </p>
      )}
      {error && (
        <div>
          <p role='alert'>{error}</p>
          <Button
            onClick={() => {
              setError('')
              setState('loading')
              setHosted('')
              setAttempt((a) => a + 1)
            }}
          >
            Resume this order
          </Button>
        </div>
      )}
      <div ref={mount} className='mt-4 min-w-0' />
      <p className='mt-4 text-xs break-all text-muted-foreground'>
        Order reference: {order}
      </p>
    </main>
  )
}
