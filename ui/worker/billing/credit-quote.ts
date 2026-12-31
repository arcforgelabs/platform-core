// AUD cents. Only the operator can configure promotional credits.
export type CreditTier = { from: number; bonusBps: number }

export const quickCredits = [2000, 5000, 10000] as const
export const minimumCredits = 500

export function parseCreditAmount(input: string) {
  if (!/^(0|[1-9][0-9]{0,5})(\.[0-9]{1,2})?$/.test(input)) return null
  const [whole, fraction = ''] = input.split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return cents >= minimumCredits ? cents : null
}

export function quoteCredits(
  amount: number,
  tiers: readonly CreditTier[] = []
) {
  const limit = 99999999
  if (
    !Number.isSafeInteger(amount) ||
    amount < minimumCredits ||
    amount > limit
  )
    throw Error('Invalid credit purchase')
  const fee = Math.round((amount * 15) / 100)
  let bonus = 0
  let previous = minimumCredits - 1
  for (const { from, bonusBps } of tiers) {
    if (
      !Number.isSafeInteger(from) ||
      from <= previous ||
      from > limit ||
      !Number.isSafeInteger(bonusBps) ||
      bonusBps < 0 ||
      bonusBps > 10000
    )
      throw Error('Invalid bonus tiers')
    if (amount >= from) bonus = Math.round((amount * bonusBps) / 10000)
    previous = from
  }
  const subtotal = amount + fee
  const credits = amount + bonus
  if (subtotal > limit || credits > limit) throw Error('Invalid credit totals')
  return { amount, fee, bonus, subtotal, credits }
}
