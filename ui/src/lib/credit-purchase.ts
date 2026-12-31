// A version identifies the exact fee schedule even for delayed payments.
// v0 prices each top-up independently. All amounts are AUD cents.
export const purchasePrefix = 'credit-v0-'
export const quickAmounts = [2000, 5000, 10000]

export function purchaseQuote(amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 500 || amount > 99999999)
    return null
  const percent =
    amount >= 200000
      ? 10
      : amount >= 50000
        ? 15
        : amount >= 10000
          ? 20
          : amount >= 5000
            ? 25
            : 30
  const fee = Math.round((amount * percent) / 100)
  const subtotal = amount + fee
  if (subtotal > 99999999) return null
  return { amount, percent, fee, subtotal, sku: purchasePrefix + amount }
}
export function purchaseFromSku(sku: string) {
  if (!sku.startsWith(purchasePrefix)) return null
  const quote = purchaseQuote(Number(sku.slice(purchasePrefix.length)))
  return quote?.sku === sku ? quote : null
}
