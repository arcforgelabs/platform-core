// Only non-secret admission identity is retained; payment state stays on the server.
export type PurchaseIntent = {
  selection: string
  request: string
  order_id?: string
}

export function readPurchaseIntent(): PurchaseIntent | null {
  try {
    const saved = sessionStorage.getItem('purchase-intent')
    if (!saved || saved.length > 2048) return null
    const intent = JSON.parse(saved) as Partial<PurchaseIntent> | null
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    if (
      !intent ||
      typeof intent.selection !== 'string' ||
      intent.selection.length > 1024 ||
      typeof intent.request !== 'string' ||
      !uuid.test(intent.request) ||
      (intent.order_id !== undefined &&
        (typeof intent.order_id !== 'string' || !uuid.test(intent.order_id)))
    )
      return null
    return {
      selection: intent.selection,
      request: intent.request,
      order_id: intent.order_id,
    }
  } catch {
    return null
  }
}

export function readPurchaseSelection(account: string | undefined) {
  try {
    const saved = JSON.parse(readPurchaseIntent()?.selection ?? 'null')
    if (!Array.isArray(saved) || saved[0] !== (account ?? null)) return null
    return {
      sku: typeof saved[1] === 'string' ? saved[1] : '',
      accountName: typeof saved[2] === 'string' ? saved[2] : '',
      agentName: typeof saved[3] === 'string' ? saved[3] : '',
    }
  } catch {
    return null
  }
}
