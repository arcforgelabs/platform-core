import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { installation } from '../installation'
import { ordersFrom } from '../routes/accounts'
import { handleBilling } from '../routes/billing'
import type { RouteContext } from '../routes/context'
import { handleSpend } from '../routes/spend'
import { handleRunner } from '../runner'
import { devCredit, devAccount, devOrderSchema } from './dev-credit'
import { walletSchema } from './dev-wallet'

it.each([false, true])(
  'pins one owner selection and reconciles claims with backup eligibility %s',
  async (eligible) => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        workers: [
          {
            name: 'proof',
            modules: true,
            script: 'export default {fetch(){return new Response("")}}',
            d1Databases: { DB: 'proof', Orders: 'orders' },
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
      const ddl = readFileSync(
        import.meta.dirname + '/dev-credit.sql',
        'utf8'
      ).replace(/^--.*$/gm, '')
      if (db.alterTestSchema)
        await db.alterTestSchema(
          ddl
            .replace('TABLE dev_credit_order', 'TABLE console.dev_credit_order')
            .replaceAll('_ms INTEGER', '_ms BIGINT') +
            walletSchema
              .replace('EXISTS dev_wallet', 'EXISTS console.dev_wallet')
              .replace('stamp INTEGER', 'stamp BIGINT') +
            ';' +
            ' GRANT SELECT, INSERT, UPDATE ON console.dev_wallet, console.dev_credit_order TO console_system;'
        )
      expect(devOrderSchema).toBe(
        ddl
          .trim()
          .replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS')
          .replace(/;$/, '')
      )

      const pin = {
        account_id: devAccount,
        buyer_uid: '11111111-1111-4111-8111-111111111111',
        order_id: '22222222-2222-4222-8222-222222222222',
        box_id: 'b7k2mq',
      }
      const env = {
        CHECKOUT_DB: (await mf.getD1Database(
          'Orders',
          'proof'
        )) as unknown as D1Database,
        DEV_CREDIT_DB: db,
        DEV_CREDIT_SETTINGS: JSON.stringify({
          ...pin,
          backup_hourly_e8: eligible ? 1000000 : null,
        }),
        ACCESS_TEAM_DOMAIN: 'team.example',
        RUNNER_CLIENT_ID: 'runner',
        RUNNER_ACCESS_AUD: 'test',
      }
      const runner = (action: string, input?: object) => {
        const data = input && JSON.stringify(input)
        return handleRunner(
          new Request(
            'https://platform.example/api/runner/dev-credit/' + action,
            data
              ? {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': String(data.length),
                  },
                  body: data,
                }
              : {}
          ),
          env,
          { verify: async () => {} }
        )
      }
      const now = Date.now()
      const day = Math.floor(now / 86400000)
      const walletView = devCredit(env)!.wallet
      const snapshot = {
        ...pin,
        currency: 'AUD',
        asOf: now - 100,
        expiresAt: now + 29000,
        prepaidE8: 1000000000,
        heldE8: 100000000,
        settledNotPostedE8: 0,
        postedE8: 0,
        usage: [],
      }
      expect(
        (
          await runner('wallet', {
            ...snapshot,
            account_id: installation.trialAccount,
          })
        ).status
      ).toBe(400)
      expect(
        (await runner('wallet', { ...snapshot, heldE8: 1000000001 })).status
      ).toBe(400)
      for (const usage of [
        [[day, 'ai', 1, 0]],
        [[day, 'unknown', 1, 0]],
        [[day + 1, 'ai', 1, 0]],
        [
          [day, 'ai', 1, 0],
          [day, 'ai', 1, 0],
        ],
      ]) {
        expect(
          (
            await runner('wallet', {
              ...snapshot,
              usage,
              settledNotPostedE8: 2,
            })
          ).status
        ).toBe(400)
      }
      expect((await runner('wallet', snapshot)).status).toBe(200)
      const read = (path: string, role = 'owner', uid = pin.buyer_uid) => {
        const url = new URL(
          'https://platform.example/api/accounts/' +
            devAccount +
            '/billing/' +
            path
        )
        const ctx = {
          url,
          checkout: env,
          identity: { uid },
          dir: { roleOf: async () => role },
        } as unknown as RouteContext
        return (path === 'statement' ? handleBilling : handleSpend)(
          new Request(url),
          ctx
        )
      }
      await expect(read('funding', 'member')).rejects.toMatchObject({
        status: 403,
      })
      expect((await read('funding', 'owner', 'other'))?.status).toBe(403)
      expect(await (await read('statement'))?.json()).toEqual({
        state: 'wallet',
        accountId: devAccount,
      })
      expect(await (await read('funding'))?.json()).toMatchObject({
        availableE8: 900000000,
      })
      expect(
        (
          await runner('wallet', {
            ...snapshot,
            asOf: now,
            heldE8: 100000000,
            prepaidE8: 970000000,
            settledNotPostedE8: 50015000,
            postedE8: 30000000,
            usage: [
              [day, 'compute', 50000000, 0],
              [day, 'ai', 15000, 10000000],
              [day, 'storage', 0, 5000000],
              [day, 'access', 0, 5000000],
              [day - 10, 'ai', 0, 10000000],
            ],
          })
        ).status
      ).toBe(200)
      expect((await runner('wallet', snapshot)).status).toBe(409)
      expect(await (await read('usage?range=7'))?.json()).toMatchObject({
        days: [
          {
            computersMinor: 50,
            tokensMinor: 10.015,
            backupsMinor: 5,
            accessMinor: 5,
            tokenUnits: null,
            pending: true,
          },
        ],
      })
      expect(await (await read('funding'))?.json()).toMatchObject({
        availableE8: 819985000,
      })
      expect(await (await read('usage?range=30'))?.json()).toMatchObject({
        days: [
          { tokensMinor: 10, pending: false },
          { tokensMinor: 10.015, pending: true },
        ],
      })
      const quote = {
        ...pin,
        quote_id: 'a'.repeat(64),
        server_label: 'Test server',
        hourly_e8: 5000000,
        backup_hourly_e8: eligible ? 1000000 : null,
        available_e8: 1000000000,
        duration_minutes: 30,
        currency: 'AUD',
        issued_ms: now - 100,
        expires_ms: now + 300000,
      }
      const intent = 'intent?order_id=' + pin.order_id
      const claim = { order_id: pin.order_id, quote_id: quote.quote_id }
      const choice = {
        sku: 'dev-credit',
        agent_name: 'Nova',
        backups: eligible,
        request_id: pin.order_id,
        quote_id: quote.quote_id,
      }
      expect(ordersFrom({}).creditPilot).toBeUndefined()
      for (const patch of [
        { CHECKOUT_DB: db },
        { PAYG_TEST_DB: db },
        { CONSOLE_WRITE_FREEZE: 'true' },
        { DEV_CREDIT_SETTINGS: '{}' },
      ]) {
        expect(
          (await ordersFrom({ ...env, ...patch }).creditPilot!(pin.buyer_uid))
            .status
        ).toBe(409)
      }
      for (const patch of [
        { account_id: installation.trialAccount },
        { expires_ms: now - 1 },
        { hourly_e8: -1 },
        { backup_hourly_e8: 2000000 },
        { duration_minutes: 61 },
        { available_e8: 1.1 },
        { extra: true },
      ]) {
        expect((await runner('quote', { ...quote, ...patch })).status).toBe(409)
      }
      if (!db.alterTestSchema)
        await expect(
          ordersFrom(env).creditPilot!(pin.buyer_uid, choice)
        ).rejects.toThrow(/no such table/)
      expect((await runner('quote', quote)).status).toBe(200)
      expect((await runner('quote', quote)).status).toBe(200)
      expect(
        (await runner('quote', { ...quote, available_e8: 3000001 })).status
      ).toBe(409)
      expect(await (await runner(intent)).json()).toEqual({ intent: null })
      expect((await runner('claim', claim)).status).toBe(409)
      const owner = ordersFrom(env).creditPilot!
      expect((await owner('other')).status).toBe(409)
      const view = await (await owner(pin.buyer_uid)).json()
      expect(view).toMatchObject({
        products: [],
        credit: { state: 'offered', backups: false },
      })
      expect(JSON.stringify(view)).not.toContain(pin.buyer_uid)
      for (const patch of [
        { backups: 1 },
        ...(!eligible ? [{ backups: true }] : []),
        { quote_id: 'x' },
        { agent_name: '' },
        { hourly_e8: 1 },
        { sku: 'team' },
      ]) {
        expect(
          (await owner(pin.buyer_uid, { ...choice, ...patch })).status
        ).toBe(409)
      }
      const clock = vi.spyOn(Date, 'now').mockReturnValue(quote.expires_ms - 1)
      const responses = await Promise.all([
        owner(pin.buyer_uid, choice),
        owner(pin.buyer_uid, choice),
      ])
      expect(responses.map((x) => x.status).sort()).toEqual([201, 409])
      expect(
        (await owner(pin.buyer_uid, { ...choice, backups: !eligible })).status
      ).toBe(409)
      expect(await (await runner(intent)).json()).toMatchObject({
        intent: {
          ...quote,
          agent_name: 'Nova',
          backups: eligible,
          state: 'requested',
        },
      })
      expect((await runner('claim', { ...claim, quote_id: 'x' })).status).toBe(
        409
      )
      clock.mockReturnValue(quote.expires_ms + 1)
      expect((await walletView.view(pin.buyer_uid, 'funding')).status).toBe(503)
      for (let i = 0; i < 2; i++)
        expect(await (await runner('claim', claim)).json()).toEqual({
          ...claim,
          state: 'claimed',
        })
      expect(await (await owner(pin.buyer_uid)).json()).toMatchObject({
        credit: { state: 'claimed', backups: eligible },
      })
    } finally {
      vi.restoreAllMocks()
      await mf.dispose()
    }
  },
  // Each case starts its own database and exercises the complete order flow.
  30_000
)
