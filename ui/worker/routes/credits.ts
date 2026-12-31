// Prepaid credits, build step 3 (credits.ts holds the provider work).
//   GET  /api/accounts/:id/topups -> {packs: [{sku, label, price_cents}]} (Owner)
//   POST /api/accounts/:id/topups {sku} -> 201 {topup_id, url} (Owner)
// Buying is the Owner's alone (the role table, authz.ts: boxes.buy).
import { audit } from '../audit'
import { authorize, HttpError } from '../authz'
import { Rejection } from '../checkout'
import { createTopUp, salePacks, type CreditsEnv } from '../credits'
import { json, type Route, type RouteContext } from './context'

const ACCOUNT_ID = /^c[0-9a-hjkmnp-tv-z]{5}$/

export interface TopUpsPort {
  packs(): Promise<{ sku: string; label: string; price_cents: number }[]>
  create(input: {
    accountId: string
    uid: string
    sku: string
  }): Promise<{ topup_id: string; url: string }>
}

export function topUpsFrom(env: CreditsEnv): TopUpsPort {
  return {
    packs: async () =>
      salePacks(env).map(({ sku, label, price_cents }) => ({
        sku,
        label,
        price_cents,
      })),
    create: (input) => createTopUp(env, input),
  }
}

export function creditsRoute(topUps: (ctx: RouteContext) => TopUpsPort) {
  const route: Route = async (request, ctx) => {
    const m = ctx.url.pathname.match(/^\/api\/accounts\/([^/]+)\/topups$/)
    if (!m) return null
    if (!ctx.dir || !ctx.identity.uid)
      return json({ error: 'not connected' }, 404)
    const accountId = m[1]
    if (!ACCOUNT_ID.test(accountId)) throw new HttpError(404, 'not found')
    if (request.method !== 'GET' && request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405)
    await authorize(ctx.dir, ctx.identity, accountId, 'boxes.buy')
    try {
      const port = topUps(ctx)
      if (request.method === 'GET') return json({ packs: await port.packs() })
      let input: unknown = null
      try {
        input = await request.json()
      } catch {
        input = null
      }
      if (
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input) ||
        Object.keys(input).some((k) => k !== 'sku') ||
        typeof (input as { sku?: unknown }).sku !== 'string'
      )
        return json({ error: 'Only a credit pack is accepted' }, 400)
      const made = await port.create({
        accountId,
        uid: ctx.identity.uid,
        sku: (input as { sku: string }).sku,
      })
      await audit(ctx, accountId, 'topup.create', made.topup_id)
      return json(made, 201)
    } catch (e) {
      if (e instanceof Rejection) return json({ error: e.message }, e.status)
      throw e
    }
  }
  return route
}

// index.ts joins this. Top-ups read Stripe, Metronome and D1 from the env.
export const handleCredits: Route = (request, ctx) =>
  creditsRoute((c) => topUpsFrom((c.checkout ?? {}) as CreditsEnv))(
    request,
    ctx
  )
