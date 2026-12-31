import type { stripeSandbox } from './provider'

type Adapter = ReturnType<typeof stripeSandbox>
type Verified = NonNullable<Awaited<ReturnType<Adapter['verified']>>>

export async function signedBody(request: Request) {
  const reply = (status: number) =>
    new Response(null, { status, headers: { 'cache-control': 'no-store' } })
  if (request.method !== 'POST') return reply(405)
  const signature = request.headers.get('stripe-signature')
  if (!signature || !request.body || request.headers.has('content-encoding'))
    return reply(400)
  let payload = ''
  try {
    const reader = request.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    let size = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > 512 * 1024) {
        await reader.cancel()
        return reply(413)
      }
      payload += decoder.decode(chunk.value, { stream: true })
    }
    payload += decoder.decode()
  } catch {
    return reply(400)
  }
  return { payload, signature }
}

// Dedicated test route only. ensureJob must atomically ensure one durable
// Gateways reservation per (accountId, orderId), including after a lost ACK.
export async function receiveSandbox(
  request: Request,
  billing: Pick<Adapter, 'receive' | 'verified'>,
  ensureJob: (payment: Verified) => Promise<void>
): Promise<Response> {
  const reply = (status: number) =>
    new Response(null, { status, headers: { 'cache-control': 'no-store' } })
  const body = await signedBody(request)
  if (body instanceof Response) return body
  const { payload, signature } = body
  let first
  try {
    first = await billing.receive(payload, signature)
  } catch (error) {
    return reply(
      error instanceof Error && error.message === 'invalid' ? 400 : 503
    )
  }
  try {
    // Only after signature, invoice, ownership and durable receipt checks.
    const payment =
      first ??
      (await billing.verified(
        JSON.parse(payload).data.object.metadata.order_id
      ))
    if (!payment) return reply(503)
    await ensureJob(payment)
    return reply(204)
  } catch {
    return reply(503)
  }
}
