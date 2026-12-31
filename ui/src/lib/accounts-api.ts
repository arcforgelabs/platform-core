import { useQuery } from '@tanstack/react-query'
import { ApiError, getJson, useMe, type Me } from './api'

// Accounts (account model Part 1). /api/me lists the person's accounts with
// their live role; the field is absent while the Worker has no directory.
export type AccountSummary = NonNullable<Me['accounts']>[number]

export function useAccounts() {
  const { data, ...rest } = useMe()
  return { ...rest, data: data?.accounts }
}

export class AccountError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    if (data.error) throw new AccountError(res.status, data.error)
    throw new ApiError(res.status)
  }
  return (await res.json()) as T
}

// The plan list (worker/checkout.ts Offer): the monthly price before GST, the
// GST the Checkout adds, the AI spend limit, and whether cancel is open.
export type Product = {
  sku: string
  label: string
  price_aud_month?: number
  gst_percent?: number
  summary?: string
  ai_allowance?: boolean
  gst_australia_only?: boolean
  cancel_anytime?: boolean
  on_sale?: boolean
}

// No account: a first box, whose account is made when it is paid. An
// account is never made on its own (11 Nov 2026).
const ordersPath = (account?: string) =>
  account
    ? `/api/accounts/${encodeURIComponent(account)}/orders`
    : '/api/orders'

export type CreditOffer = {
  account: string
  order: string
  quote: string
  server: string
  hourlyE8: number
  backupHourlyE8: number | null
  availableE8: number
  minutes: number
  expires: number
  state: 'offered' | 'expired' | 'requested' | 'claimed'
  name: string | null
  backups: boolean
}
export const requestCreditAgent = (
  offer: CreditOffer,
  name: string,
  backups: boolean
) =>
  postJson<{ order_id: string; state: 'requested' }>(
    ordersPath(offer.account),
    {
      sku: 'dev-credit',
      agent_name: name,
      request_id: offer.order,
      quote_id: offer.quote,
      backups,
    }
  )

export type PrepaidOffer = {
  account: string
  order: string
  hourlyE8: number
  holdE8: number
  expires: number
  name: string | null
  stage: number | null
  creditedCents: number | null
  state:
    | 'offer'
    | 'resume'
    | 'recover'
    | 'pending'
    | 'building'
    | 'stopped'
    | 'ready'
    | 'expired'
}
export const startPrepaid = (account: string, order: string, name: string) =>
  postJson<{ url: string; order_id: string }>(ordersPath(account), {
    sku: 'prepaid-sandbox',
    request_id: order,
    agent_name: name,
  })
export function useProducts(account?: string, enabled = true) {
  return useQuery({
    enabled,
    retry: false,
    queryKey: ['order-offers', account ?? null],
    queryFn: () =>
      getJson<{
        products: Product[]
        credit?: CreditOffer
        prepaid?: PrepaidOffer
      }>(ordersPath(account)),
    refetchInterval: (q) =>
      q.state.data?.credit?.state === 'requested' ||
      ['pending', 'building', 'resume', 'recover'].includes(
        q.state.data?.prepaid?.state ?? ''
      )
        ? 3000
        : false,
  })
}

// The order names its account (or, for a first box, the new account's name)
// and the buyer. The Worker picks an agent name when none is supplied. Admission returns a durable
// reference, not a payment effect.
export const startOrder = (
  account: string | undefined,
  order: {
    sku: string
    account_name?: string
    agent_name?: string
    request_id: string
  }
) => postJson<{ order_id: string }>(ordersPath(account), order)

export type FirstOrder = {
  status: string
  account_id?: string | null
  purchase_account?: string | null
}

// After Stripe, until the first payment lands and the account is made.
export function useFirstOrder(order: string) {
  return useQuery({
    queryKey: ['order', order],
    queryFn: () =>
      getJson<FirstOrder>(`/api/orders/${encodeURIComponent(order)}`),
    refetchInterval: (q) =>
      q.state.data?.account_id || q.state.data?.status === 'failure'
        ? false
        : 5000,
  })
}

export type CheckoutSession =
  | { state: 'embedded'; client_secret: string; publishable_key: string }
  | { state: 'hosted'; url: string }
  | { state: 'complete' | 'expired' }
export const resumeOrder = (order: string, account?: string) =>
  postJson<CheckoutSession>(
    ordersPath(account) + '/' + encodeURIComponent(order) + '/session',
    {}
  )
export function usePurchaseStatus(order: string, account?: string) {
  return useQuery({
    queryKey: ['purchase-status', order, account],
    queryFn: () =>
      getJson<{ status: string; setup: string; account_id?: string | null }>(
        ordersPath(account) + '/' + encodeURIComponent(order)
      ),
    refetchInterval: 5000,
  })
}
