import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import type Stripe from 'stripe'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  cancelWrite,
  cancellationDetails,
  CANCEL_REASONS,
} from './cancel-feedback'
import { handleApi, type Env } from './index'
import { installation } from './installation'
import type { AccountsDirectory, Role } from './keycloak'

// A real D1 (Miniflare) with the order and cancel tables.
const STAFF = installation.staffAccount
const ORIGIN = 'https://console.example'
let mf: Miniflare
let db: D1Database

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'cancel',
          modules: true,
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { DB: 'cancel' },
        },
      ],
    })
  )
  db = (await mf.getD1Database('DB', 'cancel')) as unknown as D1Database
  for (const file of [
    '0001_checkout.sql',
    '0002_order_account.sql',
    '0009_cancel_feedback.sql',
  ]) {
    const sql = readFileSync(`worker/migrations/${file}`, 'utf8').replace(
      /^--.*$/gm,
      ''
    )
    await db.batch(
      sql
        .split(';')
        .filter((s) => s.trim())
        .map((s) => db.prepare(s))
    )
  }
}, 60000)
afterAll(async () => {
  await mf?.dispose()
})
beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM cancel_feedback'),
    db.prepare('DELETE FROM checkout_orders'),
    db.prepare(
      "INSERT INTO checkout_orders(id, capability_hash, sku, price_id, created_at, origin, account_id) VALUES ('o-1', 'h', 'personal', 'price_x', 1, 'x', 'c7k2mq')"
    ),
  ])
})

function subEvent(
  id: string,
  type: 'customer.subscription.updated' | 'customer.subscription.deleted',
  sub: Record<string, unknown>
) {
  return {
    id,
    type,
    created: 1794700000,
    data: {
      object: {
        id: 'sub_1',
        cancel_at: null,
        cancel_at_period_end: false,
        canceled_at: null,
        ended_at: null,
        cancellation_details: { feedback: null, comment: null, reason: null },
        ...sub,
      },
    },
  } as unknown as Stripe.Event
}

const row = () =>
  db.prepare('SELECT * FROM cancel_feedback').first<Record<string, unknown>>()

describe('cancel feedback', () => {
  it('sends only Stripe reasons and a trimmed, bounded comment', () => {
    expect(cancellationDetails('too_expensive', '  price  ')).toEqual({
      feedback: 'too_expensive',
      comment: 'price',
    })
    expect(cancellationDetails('free_beer', '   ')).toEqual({})
    expect(cancellationDetails('other', 'x'.repeat(6000)).comment).toHaveLength(
      5000
    )
    expect(CANCEL_REASONS.map(([v]) => v)).toEqual([
      'too_expensive',
      'missing_features',
      'switched_service',
      'unused',
      'too_complex',
      'customer_service',
      'low_quality',
      'other',
    ])
  })

  it('makes no row for a subscription that is not cancelled', () => {
    expect(
      cancelWrite(
        db,
        subEvent('evt_0', 'customer.subscription.updated', {}),
        'o-1'
      )
    ).toBeNull()
  })

  it('saves the answer, keeps it when the end event has none, and marks the end', async () => {
    await cancelWrite(
      db,
      subEvent('evt_1', 'customer.subscription.updated', {
        cancel_at_period_end: true,
        canceled_at: 1794700100,
        cancellation_details: {
          feedback: 'missing_features',
          comment: 'No calendar sync',
          reason: 'cancellation_requested',
        },
      }),
      'o-1'
    )!.run()
    expect(await row()).toMatchObject({
      account_id: 'c7k2mq',
      feedback: 'missing_features',
      comment: 'No calendar sync',
      reason: 'cancellation_requested',
      requested_at: 1794700100000,
      ended_at: null,
    })
    await cancelWrite(
      db,
      subEvent('evt_2', 'customer.subscription.deleted', {
        ended_at: 1794800000,
      }),
      'o-1'
    )!.run()
    expect(await row()).toMatchObject({
      feedback: 'missing_features',
      comment: 'No calendar sync',
      ended_at: 1794800000000,
      event_id: 'evt_2',
    })
  })

  it('records a missed-payment end with no answer', async () => {
    await cancelWrite(
      db,
      subEvent('evt_3', 'customer.subscription.deleted', {
        cancellation_details: {
          feedback: null,
          comment: null,
          reason: 'payment_failed',
        },
      }),
      'o-1'
    )!.run()
    expect(await row()).toMatchObject({
      feedback: null,
      reason: 'payment_failed',
      requested_at: 1794700000000,
    })
  })

  it('shows the report only to an Owner of the staff account', async () => {
    await cancelWrite(
      db,
      subEvent('evt_4', 'customer.subscription.deleted', {
        cancellation_details: {
          feedback: 'too_expensive',
          comment: null,
          reason: 'cancellation_requested',
        },
      }),
      'o-1'
    )!.run()
    const call = async (role: Role | null) => {
      const env = {
        ASSETS: {} as Fetcher,
        CLAWS: {} as KVNamespace,
        ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
        ACCESS_AUD: 'aud',
        CONSOLE_ORIGIN: ORIGIN,
        STAFF_ACCOUNT_ID: STAFF,
        CHECKOUT_DB: db,
      } as Env
      const dir = {
        roleOf: async (account: string) => (account === STAFF ? role : 'owner'),
      } as unknown as AccountsDirectory
      const res = await handleApi(
        new Request(`${ORIGIN}/api/staff/cancel-feedback`, {
          headers: { origin: ORIGIN },
        }),
        env,
        {
          verify: async () => ({
            email: 'me@x.example',
            name: 'me',
            uid: 'u-1',
            orgs: [],
          }),
          directory: dir,
        }
      )
      return {
        status: res.status,
        body: (await res.json()) as {
          reasons: { feedback: string | null; label: string; count: number }[]
          recent: unknown[]
        },
      }
    }
    expect((await call(null)).status).toBe(404)
    expect((await call('member')).status).toBe(403)
    expect((await call('admin')).status).toBe(403)
    const ok = await call('owner')
    expect(ok.status).toBe(200)
    expect(ok.body.reasons[0]).toEqual({
      feedback: 'too_expensive',
      label: 'It costs too much',
      count: 1,
    })
    expect(ok.body.reasons.at(-1)).toMatchObject({ feedback: null, count: 0 })
    expect(ok.body.recent).toHaveLength(1)
  })
})
