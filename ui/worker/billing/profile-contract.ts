// Public billing fields only. Neither Stripe identifiers nor card secrets cross this boundary.
export type BillingProfile = {
  name: string | null
  email: string | null
  country: string | null
  canUpdate: boolean
  card: {
    brand: string
    last4: string
    expMonth: number
    expYear: number
    createdAt: number // Unix milliseconds, like invoice issuedAt
  } | null
}
export type PaymentPortal = { url: string }
