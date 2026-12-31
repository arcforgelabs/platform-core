import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import Stripe from 'stripe'
import { it, expect, vi } from 'vitest'
import { consoleData } from '../data'
import { provisioning } from '../gateways/provisioning'
import { stripeSandbox } from './provider'
import { receiveSandbox } from './receiver'
import { rehearseMigration } from './rehearsal'
import { rehearsalFixture } from './rehearsal.fixture'
import { recordCharge, usagePage } from './usage'

it('serializes competing quotes and merges measured costs behind the account boundary', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'billing',
          modules: true,
          script: 'export default {fetch(){return new Response("")}}',
          d1Databases: { DB: 'billing' },
        },
      ],
    })
  )
  try {
    const raw = (await mf.getD1Database(
      'DB',
      'billing'
    )) as unknown as D1Database & {
      alterTestSchema?: (sql: string) => Promise<unknown>
    }
    const sql = (name: string) =>
      readFileSync(import.meta.dirname + '/' + name, 'utf8').replace(
        /^--.*$/gm,
        ''
      )
    if (!raw.alterTestSchema)
      await raw.batch(
        sql('../migrations/0048_billing.sql')
          .split(';')
          .filter((s) => s.trim())
          .map((s) => raw.prepare(s))
      )
    const data = consoleData({ CHECKOUT_DB: raw })!
    const accountId = 'c00001'
    const setting = 'test:c00001:cus_a'
    const db = data.system()
    const { evidence } = rehearsalFixture()
    evidence.validUntil = Date.now() + 60000
    const meter = {
      accountId,
      customer: 'meter',
      contract: 'contract',
      live: false,
    } as const
    const run = () => rehearseMigration(db, setting, evidence, meter)
    const [first, replay] = await Promise.all([run(), run()])
    expect(first.state).toBe('matched')
    expect(replay).toEqual(first)
    expect(
      await rehearseMigration(db, setting, evidence, {
        ...meter,
        contract: 'other',
      })
    ).toMatchObject({ state: 'review' })
    expect(
      await rehearseMigration(
        db,
        setting,
        { ...evidence, pendingInvoices: 1 },
        meter
      )
    ).toMatchObject({ state: 'review' })
    const foreign = JSON.parse(
      JSON.stringify(evidence).replaceAll('c00001', 'c00002')
    )
    expect(
      await rehearseMigration(db, 'test:c00002:cus_a', foreign, {
        ...meter,
        accountId: 'c00002',
      })
    ).toMatchObject({ state: 'review', reason: 'ledger' })
    expect(await run()).toEqual(first)
    const secret = 'whsec_' + crypto.randomUUID()
    const connect = (legacy?: string) =>
      stripeSandbox(
        data.system(),
        {
          STRIPE_WEBHOOK_SECRET: legacy,
          BILLING_SANDBOX_WEBHOOK_SECRET: secret,
          BILLING_SANDBOX_ACCOUNT: 'acct_test',
          STRIPE_SECRET_KEY: 'rk_test_local',
          BILLING_SHADOW: setting,
        },
        accountId,
        {
          authorized: async () => true,
          price: async () => ({
            priceId: 'price_a',
            currency: 'AUD',
            amountMinor: 500,
            recurringMinor: 1000,
            validUntil: Date.now() + 60000,
            usageTerms: 'metered',
          }),
        }
      )
    expect(() => connect(secret)).toThrow('unavailable')
    const request = {
      version: 1,
      accountId,
      requestId: 'req1',
      actorId: 'a',
      placement: { kind: 'new', offerId: 'plan' },
      source: { kind: 'template', id: 'tmp', revision: 'v1' },
    } as const
    const [q, retry] = await Promise.all([
      connect().quote(request),
      connect().quote(request),
    ])
    expect(retry).toEqual(q)
    // Exercise the Gateways consumer against Billing, with no provider effects.
    const jobs = new Map<string, unknown>()
    const dispatched: string[] = []
    const gateway = provisioning(true, {
      billing: {
        ...connect(),
        verified: (orderId) => connect().verified(orderId),
      },
      allowed: async () => true,
      transaction: async (fn) =>
        fn({
          get: async <T>(key: string) => jobs.get(key) as T | undefined,
          put: async (key, value) => {
            jobs.set(key, structuredClone(value))
          },
        }),
      dispatch: async (job) => {
        dispatched.push(job.jobId)
      },
      inspect: async () => 'pending',
      verify: async () => null,
    })
    const offer = await gateway.quote(request)
    expect(offer).toEqual(q)
    await gateway.accept(offer)
    await expect(gateway.advance(accountId, q.orderId)).rejects.toThrow(
      'denied'
    )
    await expect(
      connect().quote({ ...request, accountId: 'c00002' })
    ).rejects.toThrow('denied')
    if (raw.alterTestSchema) {
      const app = await data.forAccount(accountId)
      await expect(
        app.prepare('SELECT * FROM billing_records').all()
      ).rejects.toThrow()
      await expect(
        app.prepare('SELECT * FROM billing_usage').all()
      ).rejects.toThrow()
    }
    const common = { currency: 'aud', livemode: false, customer: 'cus_a' }
    const invoice = {
      ...common,
      id: 'in_a',
      status: 'paid',
      amount_paid: 500,
      amount_due: 500,
      amount_remaining: 0,
      post_payment_credit_notes_amount: 0,
      metadata: {
        account_id: accountId,
        order_id: q.orderId,
        quote_revision: q.quoteRevision,
      },
      lines: {
        has_more: false,
        data: [
          {
            ...common,
            quantity: 1,
            pricing: { price_details: { price: 'price_a' } },
          },
        ],
      },
    }
    let refund = false
    vi.stubGlobal('fetch', async (url: RequestInfo | URL) => {
      const path = new URL(
        typeof url === 'string' || url instanceof URL ? url : url.url
      ).pathname
      switch (path) {
        case '/v1/account':
          return Response.json({ id: 'acct_test' })
        case '/v1/invoices/in_a':
          return Response.json(invoice)
        case '/v1/invoice_payments':
          return Response.json({
            has_more: false,
            data: [
              {
                ...common,
                status: 'paid',
                amount_paid: 500,
                invoice: 'in_a',
                payment: {
                  type: 'payment_intent',
                  payment_intent: {
                    ...common,
                    id: 'pi_a',
                    amount_received: 500,
                    status: 'succeeded',
                    latest_charge: 'ch_a',
                  },
                },
              },
            ],
          })
        case '/v1/charges/ch_a':
          return Response.json({
            ...common,
            id: 'ch_a',
            payment_intent: 'pi_a',
            amount_captured: 500,
            status: 'succeeded',
            amount_refunded: 0,
            disputed: false,
          })
        case '/v1/refunds':
          return Response.json({
            has_more: false,
            data: refund ? [{ status: 'pending' }] : [],
          })
        default:
          throw new Error('unexpected provider request')
      }
    })
    try {
      async function notify(id: string) {
        const payload = JSON.stringify({
          id,
          type: 'invoice.paid',
          livemode: false,
          data: { object: invoice },
        })
        return connect().receive(
          payload,
          await Stripe.webhooks.generateTestHeaderStringAsync({
            payload,
            secret,
          })
        )
      }
      const results = await Promise.all([notify('evt1'), notify('evt2')])
      expect(results.filter(Boolean)).toHaveLength(1)
      expect(await connect().verified(q.orderId)).toMatchObject({
        ...q,
        paymentState: 'verified',
      })
      const payload = JSON.stringify({
        id: 'evt_receiver',
        type: 'invoice.paid',
        livemode: false,
        data: { object: invoice },
      })
      const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
        payload,
        secret,
      })
      const deliver = (body: string, ack: boolean) =>
        receiveSandbox(
          new Request('https://example.test', {
            method: 'POST',
            body,
            headers: { 'Stripe-Signature': signature },
          }),
          connect(),
          async (payment) => {
            await gateway.advance(payment.accountId, payment.orderId)
            if (!ack) throw new Error('lost acknowledgement')
          }
        )
      expect((await deliver(payload + ' ', true)).status).toBe(400)
      expect((await deliver(payload, false)).status).toBe(503)
      expect((await deliver(payload, true)).status).toBe(204)
      const job = await gateway.advance(accountId, q.orderId)
      await gateway.advance(accountId, q.orderId)
      await gateway.accept(offer)
      expect(await notify('evt3')).toBeNull()
      expect((await gateway.advance(accountId, q.orderId)).jobId).toBe(
        job.jobId
      )
      expect(dispatched).toEqual([job.jobId])
      const receipt = await connect().recordFulfilment(job)
      expect(receipt.quoteRevision).toBe(q.quoteRevision)
      await expect(
        connect().recordFulfilment({ ...job, jobId: 'another' })
      ).rejects.toThrow('conflict')
      const failed = await connect().recordFulfilment({
        ...job,
        state: 'failed',
      })
      expect(await connect().recordFulfilment(job)).toEqual(failed)
      await expect(
        connect().recordFulfilment({
          ...job,
          state: 'ready',
          target: {
            computerId: 'c',
            gatewayId: 'g',
            generation: 1,
            agentId: 'a',
            upstreamAgentId: 'u',
          },
        })
      ).rejects.toThrow('conflict')
      refund = true
      await expect(connect().verified(q.orderId)).rejects.toThrow('unavailable')
    } finally {
      vi.unstubAllGlobals()
    }
    const serviceDay = '2026-11-30'
    const event = {
      accountId,
      eventId: 't1',
      serviceDay,
      service: 'tokens',
      currency: 'AUD',
      amountMinor: 100,
      units: 500,
      pending: true,
    } as const
    await recordCharge(db, setting, event)
    await recordCharge(db, setting, { ...event, pending: false })
    await recordCharge(db, setting, event)
    await expect(
      recordCharge(db, setting, { ...event, amountMinor: 200 })
    ).rejects.toThrow('conflict')
    await expect(
      recordCharge(db, 'test:c00002:cus_b', { ...event, accountId: 'c00002' })
    ).rejects.toThrow('conflict')
    await recordCharge(db, setting, {
      ...event,
      eventId: 'b1',
      service: 'backups',
      amountMinor: 0,
      units: 1,
      pending: false,
    })
    await recordCharge(db, setting, {
      ...event,
      eventId: 't2',
      serviceDay: '2026-12-01',
    })
    if (raw.alterTestSchema) {
      const other = await data.forAccount('c00002')
      const rows = await other
        .prepare('SELECT amount_minor FROM billing_usage')
        .all()
      expect(rows.results).toEqual([])
    }
    const usage = await usagePage(
      accountId,
      Date.UTC(2026, 11, 1),
      '7',
      {
        currency: 'AUD',
        through: '2026-12-01',
        more: false,
        days: [{ date: serviceDay, computerCents: 400, pending: false }],
      },
      await data.forAccount(accountId)
    )
    expect(usage.days).toMatchObject([
      {
        date: serviceDay,
        tokensMinor: 100,
        tokenUnits: 500,
        backupsMinor: 0,
        computersMinor: 400,
        pending: false,
      },
      {
        date: '2026-12-01',
        tokensMinor: 100,
        backupsMinor: null,
        computersMinor: null,
        pending: true,
      },
    ])
  } finally {
    await mf.dispose()
  }
}, 60000)
