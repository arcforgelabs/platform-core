import { stripeSandbox } from './billing/provider'
import { receiveSandbox } from './billing/receiver'

// Separate Worker entry. Never mount on the console or its checkout webhook.
// The sandbox operator supplies the isolated database and fixed account.
export function sandboxWorker(
  bindings: () => Parameters<typeof stripeSandbox> | null,
  ensureJob: Parameters<typeof receiveSandbox>[2]
) {
  return {
    async fetch(request: Request) {
      const url = new URL(request.url)
      if (
        url.pathname !== '/stripe/sandbox' ||
        url.search ||
        url.protocol !== 'https:'
      )
        return new Response(null, { status: 404 })
      if (request.method !== 'POST') return new Response(null, { status: 405 })
      try {
        const args = bindings()
        if (!args) return new Response(null, { status: 404 })
        return await receiveSandbox(request, stripeSandbox(...args), ensureJob)
      } catch {
        return new Response(null, { status: 503 })
      }
    },
  }
}
