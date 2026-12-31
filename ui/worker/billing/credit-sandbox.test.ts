import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import Stripe from 'stripe'
import { expect, it, vi } from 'vitest'
import { installation } from '../installation'
import { parseCreditAmount, quoteCredits } from './credit-quote'
import { creditSandbox } from './credit-sandbox'

const tiers = [{ from: 10000, bonusBps: 200 }]
it('accepts exact AUD values and keeps fees monotonic across tier boundaries', () => {
  for (const invalid of ['4.99', '5.001', '-5', '1e2', '5x', ''])
    expect(parseCreditAmount(invalid)).toBeNull()
  expect(parseCreditAmount('5.00')).toBe(500)
  expect(parseCreditAmount('27.51')).toBe(2751)
  expect(() => quoteCredits(499, tiers)).toThrow()
  expect(() => quoteCredits(500.5, tiers)).toThrow()
  expect(quoteCredits(500, tiers).fee).toBe(75)
  expect(quoteCredits(5000, tiers).fee).toBe(750)
  expect(quoteCredits(2751)).toEqual({
    amount: 2751,
    fee: 413,
    subtotal: 3164,
    credits: 2751,
    bonus: 0,
  })
  expect(quoteCredits(10000).credits).toBe(10000)
  expect(quoteCredits(10000, tiers).credits).toBe(10200)
  for (const n of [4999, 5000, 9999, 10000])
    expect(quoteCredits(n + 1, tiers).subtotal).toBeGreaterThan(
      quoteCredits(n, tiers).subtotal
    )
})

it.each([
  [500, false, false],
  [0, false, false],
  [1150, true, false],
  [1150, true, true],
  [0, true, false],
] as const)(
  'credits face value once with %i cents tax and volume pricing %s, lost response %s',
  async (tax, volume, lost) => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        workers: [
          {
            name: 'proof',
            modules: true,
            script: 'export default {fetch(){return new Response("")}}',
            d1Databases: { DB: 'proof' },
          },
        ],
      })
    )
    try {
      const db = (await mf.getD1Database(
        'DB',
        'proof'
      )) as unknown as D1Database & {
        alterTestSchema?: (sql: string) => Promise<unknown>
      }
      const schema = (name: string) =>
        readFileSync(import.meta.dirname + '/' + name, 'utf8').replace(
          /^--.*$/gm,
          ''
        )
      const run = schema('credit-sandbox.sql')
      if (db.alterTestSchema)
        await db.alterTestSchema(
          run.replace(' credit_topups', ' console.credit_topups')
        )
      else
        await db.batch(
          (schema('../migrations/0004_credit_topups.sql') + run)
            .split(';')
            .filter((s) => s.trim())
            .map((s) => db.prepare(s))
        )
      const b = {
        storage: { CHECKOUT_DB: db },
        origin: 'https://credits.example',
        stripeKey: 'sk_test_synthetic',
        signingSecret: 'whsec_synthetic',
        metronomeSandboxKey: 'synthetic',
        accountId: 'c00001',
        stripeAccount: 'acct_test',
        priceId: 'price_test',
        volume: volume
          ? {
              tiers: tax ? undefined : tiers,
              product: 'prod_credit',
              service: 'prod_service',
            }
          : undefined,
        creditProductId: installation.sandboxCreditProduct,
      }
      const receiver = creditSandbox(b)
      let wrongTotal = false,
        wrongPrice = false
      let lookups = 0,
        card = 'wrong',
        paid = false,
        starts = 0,
        edits = 0,
        topup = ''
      const session = () => ({
        id: 'cs_test_one',
        object: 'checkout.session',
        mode: 'payment',
        livemode: false,
        metadata: { topup_id: topup, account_id: b.accountId },
        client_reference_id: topup,
        currency: 'aud',
        payment_status: paid ? 'paid' : 'unpaid',
        status: 'complete',
        automatic_tax: { enabled: true, status: 'complete' },
        amount_subtotal: volume ? 11500 : 5000,
        amount_total: (volume ? 11500 : 5000) + tax + (wrongTotal ? 1 : 0),
        total_details: {
          amount_tax: tax,
          amount_discount: 0,
          amount_shipping: 0,
        },
        line_items: {
          has_more: false,
          data: volume
            ? [10000, 1500].map((amount, i) => ({
                quantity: 1,
                amount_subtotal: amount,
                amount_total: amount + (tax ? amount / 10 : 0),
                amount_discount: 0,
                amount_tax: tax ? amount / 10 : 0,
                price: {
                  product: i
                    ? wrongPrice
                      ? 'prod_wrong'
                      : 'prod_service'
                    : 'prod_credit',
                  unit_amount: amount,
                  currency: 'aud',
                  tax_behavior: 'exclusive',
                },
              }))
            : [
                {
                  quantity: 1,
                  amount_subtotal: 5000,
                  amount_total: 5000 + tax,
                  price: {
                    id: wrongPrice ? 'price_other' : b.priceId,
                    tax_behavior: 'exclusive',
                  },
                },
              ],
        },
      })
      vi.stubGlobal(
        'fetch',
        async (url: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(
            typeof url === 'string' || url instanceof URL ? url : url.url
          ).pathname
          switch (path) {
            case '/v1/account':
              return Response.json({ id: b.stripeAccount })
            case '/v1/contract-pricing/rate-cards/get':
              lookups++
              return Response.json({ data: { id: card } })
            case '/v1/customers':
              return Response.json({
                data: init?.method === 'POST' ? { id: 'customer' } : [],
                next_page: null,
              })
            case '/v1/prices/price_test':
              return Response.json({
                id: b.priceId,
                product: 'prod_credit',
                active: true,
                type: 'one_time',
                currency: 'aud',
                unit_amount: 5000,
                livemode: false,
                tax_behavior: 'exclusive',
              })
            case '/v1/checkout/sessions':
              if (volume) {
                const form = new URLSearchParams(String(init?.body))
                expect(form.get('line_items[0][price_data][unit_amount]')).toBe(
                  '10000'
                )
                expect(form.get('line_items[1][price_data][unit_amount]')).toBe(
                  '1500'
                )
                expect(form.get('automatic_tax[enabled]')).toBe('true')
              }
              starts++
              return Response.json({
                id: 'cs_test_one',
                livemode: false,
                url: 'https://checkout.stripe.com/test',
              })
            case '/v1/checkout/sessions/cs_test_one':
              return Response.json(session())
            case '/v2/contracts/list':
              return Response.json({ data: [] })
            case '/v1/contracts/create':
              return Response.json({ data: { id: 'contract' } })
            case '/v2/contracts/edit': {
              edits++
              if (lost) throw Error('Lost response')
              const edit = JSON.parse(String(init?.body))
              expect(edit.uniqueness_key).toBe('topup-' + topup)
              expect(
                edit.add_commits[0].access_schedule.schedule_items[0].amount
              ).toBe(volume ? (tax ? 100 : 102) : 50)
              expect(edit.add_commits[0].invoice_schedule).toBeUndefined()
              return Response.json({
                data: { edit: { add_commits: [{ id: 'commit' }] } },
              })
            }
            default:
              throw new Error(path)
          }
        }
      )
      await expect(
        creditSandbox({ ...b, stripeKey: 'rk_live_fake' }).start()
      ).rejects.toThrow()
      await expect(receiver.start()).rejects.toThrow()
      expect(lookups).toBe(1)
      card = installation.sandboxRateCard
      if (volume) await expect(receiver.start(499)).rejects.toThrow()
      topup = (await receiver.start(volume ? 10000 : undefined)).topup_id
      await expect(receiver.start(volume ? 10000 : undefined)).rejects.toThrow()
      expect(starts).toBe(1)
      async function send(
        type: string,
        livemode = false,
        secret = b.signingSecret
      ) {
        const payload = JSON.stringify({
          object: 'event',
          id: 'evt_' + type,
          type,
          livemode,
          data: { object: session() },
        })
        const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
          secret,
          payload,
        })
        return (
          await receiver.fetch(
            new Request(b.origin + '/stripe/credits/sandbox', {
              method: 'POST',
              headers: { 'stripe-signature': signature },
              body: payload,
            })
          )
        ).status
      }
      const complete = 'checkout.session.completed'
      expect(
        (await receiver.fetch(new Request(b.origin + '/webhooks/stripe')))
          .status
      ).toBe(404)
      expect(await send(complete, true)).toBe(400)
      expect(await send(complete, false, 'wrong')).toBe(400)
      expect(await send('invoice.paid')).toBe(400)
      expect(await send(complete)).toBe(204)
      expect(await send('checkout.session.async_payment_failed')).toBe(204)
      expect(edits).toBe(0)
      paid = true
      const success = 'checkout.session.async_payment_succeeded'
      wrongTotal = true
      expect(await send(success)).toBe(503)
      wrongTotal = false
      wrongPrice = true
      expect(await send(success)).toBe(503)
      wrongPrice = false
      expect(edits).toBe(0)
      if (lost) {
        expect(await send(success)).toBe(503)
        const claim = () =>
          db
            .prepare('SELECT paid_at, commit_id FROM credit_topups')
            .first<{ paid_at: number; commit_id: string | null }>()
        const first = await claim()
        expect(first?.paid_at).toBeGreaterThan(0)
        expect(first?.commit_id).toBeNull()
        expect(await send(success)).toBe(503)
        expect(await claim()).toEqual(first)
        expect(edits).toBe(1)
        return
      }
      if (volume) {
        const responses = await Promise.all([send(success), send(success)])
        expect(responses).toContain(204)
        expect(responses.every((code) => code === 204 || code === 503)).toBe(
          true
        )
      } else expect(await send(success)).toBe(204)
      expect(await send(success)).toBe(204)
      expect(edits).toBe(1)
      expect(
        await db
          .prepare('SELECT commit_id, commit_cents FROM credit_topups')
          .first()
      ).toEqual({
        commit_id: 'commit',
        commit_cents: volume ? (tax ? 10000 : 10200) : 5000,
      })
    } finally {
      vi.unstubAllGlobals()
      await mf.dispose()
    }
  },
  60000
)
