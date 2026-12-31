/// <reference lib="dom" />
import { test, expect } from '@playwright/test'
import {
  Miniflare,
  convertV4MiniflareOptions,
  Response as RuntimeResponse,
} from 'miniflare'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, resolve } from 'node:path'

// Built UI, real Worker routing/Origin guard, native D1 and production CSP.
// Authentication/directory and Stripe are explicitly synthetic boundaries.
// Nothing calls a real provider. Separate real sandbox acceptance is required.
for (const width of [390, 1280]) {
  test(
    'authenticated purchase on the Stripe page and reload recovery at ' + width,
    async ({ browser }) => {
      const dir = mkdtempSync(resolve(tmpdir(), 'embedded-browser-'))
      const fixture = resolve(dir, 'entry.ts')
      writeFileSync(
        fixture,
        'import worker, {handleApi} from ' +
          JSON.stringify(resolve('worker/index.ts')) +
          ';\n' +
          'let loseAdmission = true; export default { async fetch(request,env) {\n' +
          'if (!new URL(request.url).pathname.startsWith("/api/")) return worker.fetch(request,env);\n' +
          'const account = request.headers.get("x-fixture-account") === "yes"; const role=request.headers.get("x-fixture-role") || "owner";\n' +
          'const identity={uid:"154503e8-c46d-48e2-80f3-a6e05ee4278b",email:"fixture@example.test",name:"Fixture",orgs:[]};\n' +
          'const directory={accountsOf:async()=>account?[{id:"c7k2mq",name:"Example",role}]:[],roleOf:async(id)=>account&&id==="c7k2mq"?role:null};\n' +
          'const result=await handleApi(request,env,{verify:async()=>identity,directory});\n' +
          'if(loseAdmission && request.method==="POST" && new URL(request.url).pathname==="/api/orders" && result.status===201){loseAdmission=false;return Response.json({error:"Synthetic admission response lost"},{status:503})}return result;}};'
      )
      const config = resolve(dir, 'wrangler.json')
      writeFileSync(
        config,
        JSON.stringify({
          name: 'embedded-browser',
          main: fixture,
          compatibility_date: '2026-10-01',
        })
      )
      execFileSync(
        'pnpm',
        [
          'exec',
          'wrangler',
          'deploy',
          '--dry-run',
          '--config',
          config,
          '--outdir',
          dir,
        ],
        { stdio: 'pipe', timeout: 60000 }
      )
      const snapshots = new Map<string, string>()
      let lostSession = true
      let sessionCreates = 0
      let complete = false
      let paid = false
      let failed = false
      let account = false
      let role = 'owner'
      // Reserve an isolated loopback origin for the real exact-Origin guard.
      const reservation = createServer()
      await new Promise<void>((done) =>
        reservation.listen(0, '127.0.0.1', done)
      )
      const address = reservation.address()
      if (!address || typeof address === 'string')
        throw new Error('No loopback port')
      const port = address.port
      await new Promise<void>((done, fail) =>
        reservation.close((e) => (e ? fail(e) : done()))
      )
      const origin = 'http://127.0.0.1:' + port
      const logicalOrigin = 'https://console.example'
      const mf = new Miniflare(
        convertV4MiniflareOptions({
          host: '127.0.0.1',
          port,
          workers: [
            {
              name: 'embedded-browser',
              modules: true,
              scriptPath: resolve(dir, 'entry.js'),
              modulesRoot: dir,
              compatibilityDate: '2026-10-01',
              d1Databases: { CHECKOUT_DB: 'orders' },
              kvNamespaces: ['CLAWS'],
              ratelimits: {
                CHECKOUT_LIMITER: {
                  namespace_id: '1',
                  simple: { limit: 100, period: 60 },
                },
              },
              bindings: {
                CHECKOUT_ORIGIN: logicalOrigin,
                CONSOLE_ORIGIN: origin,
                STRIPE_SECRET_KEY: 'rk_test_synthetic',
                STRIPE_PUBLISHABLE_KEY: 'pk_test_synthetic',
                STRIPE_WEBHOOK_SECRET: 'whsec_synthetic',
                CHECKOUT_CATALOGUE: JSON.stringify([
                  {
                    sku: 'personal',
                    label: 'Personal',
                    price_id: 'price_synthetic',
                    price_state: 'draft',
                  },
                ]),
              },
              serviceBindings: {
                ASSETS: (request) => {
                  const path = new URL(request.url).pathname
                  const file =
                    path.startsWith('/assets/') ||
                    path.startsWith('/fonts/') ||
                    path === '/theme-boot.js'
                      ? resolve(
                          process.env.CHECKOUT_ASSETS_DIR || 'dist',
                          '.' + path
                        )
                      : resolve(
                          process.env.CHECKOUT_ASSETS_DIR || 'dist',
                          'index.html'
                        )
                  return new RuntimeResponse(readFileSync(file), {
                    headers: {
                      'content-type':
                        (
                          {
                            '.js': 'text/javascript',
                            '.css': 'text/css',
                            '.woff2': 'font/woff2',
                          } as Record<string, string>
                        )[extname(file)] || 'text/html',
                    },
                  })
                },
              },
              outboundService: async (request) => {
                const url = new URL(request.url)
                expect(url.hostname).toBe('api.stripe.com')
                if (url.pathname === '/v1/prices/price_synthetic')
                  return RuntimeResponse.json({
                    id: 'price_synthetic',
                    active: true,
                    livemode: false,
                    type: 'recurring',
                  })
                if (
                  url.pathname === '/v1/checkout/sessions' &&
                  request.method === 'POST'
                ) {
                  sessionCreates++
                  const body = await request.text(),
                    params = new URLSearchParams(body)
                  const id = params.get('metadata[order_id]')!,
                    key = request.headers.get('idempotency-key')!
                  expect(key).toBe('checkout-v3-' + id)
                  const row = await db
                    .prepare(
                      'SELECT request_params FROM checkout_orders WHERE id = ?'
                    )
                    .bind(id)
                    .first<{ request_params: string }>()
                  expect(JSON.parse(row!.request_params).ui_mode).toBe(
                    'hosted_page'
                  )
                  if (snapshots.has(key)) expect(body).toBe(snapshots.get(key))
                  else snapshots.set(key, body)
                  if (lostSession) {
                    lostSession = false
                    return RuntimeResponse.json(
                      {
                        error: {
                          type: 'api_error',
                          message: 'Synthetic session response loss',
                        },
                      },
                      { status: 503 }
                    )
                  }
                  return RuntimeResponse.json({
                    id: 'cs_' + id,
                    livemode: false,
                    metadata: { order_id: id },
                  })
                }
                if (url.pathname.startsWith('/v1/checkout/sessions/cs_')) {
                  const id = url.pathname.slice(
                    '/v1/checkout/sessions/cs_'.length
                  )
                  return RuntimeResponse.json({
                    id: 'cs_' + id,
                    livemode: false,
                    mode: 'subscription',
                    ui_mode: 'hosted_page',
                    url: 'https://checkout.stripe.com/c/' + id,
                    status: complete ? 'complete' : 'open',
                    metadata: { order_id: id },
                    line_items: {
                      data: [{ price: { id: 'price_synthetic' }, quantity: 1 }],
                    },
                    client_secret: 'synthetic-private',
                    subscription: paid ? 'sub_' + id : null,
                  })
                }
                if (url.pathname.startsWith('/v1/subscriptions/sub_')) {
                  const id = url.pathname.slice('/v1/subscriptions/sub_'.length)
                  return RuntimeResponse.json({
                    livemode: false,
                    status: failed ? 'past_due' : 'active',
                    metadata: { order_id: id },
                    items: {
                      data: [{ price: { id: 'price_synthetic' }, quantity: 1 }],
                    },
                    latest_invoice: {
                      status: failed ? 'open' : 'paid',
                      livemode: false,
                    },
                  })
                }
                if (url.pathname === '/v1/invoice_payments')
                  return RuntimeResponse.json({ data: [] })
                throw new Error('Unexpected provider boundary')
              },
            },
          ],
        })
      )
      const db = await mf.getD1Database('CHECKOUT_DB', 'embedded-browser')
      for (const file of readdirSync('worker/migrations')
        .filter((f) => f.endsWith('.sql'))
        .sort()) {
        const [plain, trigger] = readFileSync(
          'worker/migrations/' + file,
          'utf8'
        )
          .replace(/^--.*$/gm, '')
          .split('CREATE TRIGGER')
        for (const sql of plain.split(';').filter((s) => s.trim()))
          await db.prepare(sql).run()
        if (trigger) await db.prepare('CREATE TRIGGER' + trigger).run()
      }
      expect((await mf.ready).origin).toBe(origin)
      const context = await browser.newContext({
        viewport: { width, height: 900 },
      })
      const page = await context.newPage()
      const violations: string[] = []
      await page.exposeFunction('recordCheckoutCspViolation', (value: string) =>
        violations.push(value)
      )
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          void (
            window as unknown as {
              recordCheckoutCspViolation: (value: string) => Promise<void>
            }
          ).recordCheckoutCspViolation(
            event.violatedDirective + ':' + event.blockedURI
          )
        })
      })
      page.on('pageerror', (e) => violations.push(e.message))
      try {
        await context.route('**/*', async (route) => {
          const url = new URL(route.request().url())
          if (url.origin === origin)
            return route.continue({
              headers: {
                ...route.request().headers(),
                'x-fixture-account': account ? 'yes' : 'no',
                'x-fixture-role': role,
              },
            })
          if (url.hostname === 'js.stripe.com')
            return route.fulfill({
              contentType: 'text/javascript',
              body: 'window.Stripe=function(){return {createEmbeddedCheckoutPage:async function(options){const secret=await options.fetchClientSecret();if(secret!=="synthetic-private")throw Error("Invalid fixture");let frame;const receive=function(e){if(e.origin==="https://checkout.stripe.com"&&e.data==="synthetic-complete")options.onComplete()};window.addEventListener("message",receive);return{mount:function(node){frame=document.createElement("iframe");frame.title="Synthetic Stripe payment";frame.src="https://checkout.stripe.com/embedded-fixture";frame.style.width="100%";frame.style.height="180px";node.append(frame)},destroy:function(){frame?.remove();window.removeEventListener("message",receive)}}}}};',
            })
          if (url.hostname === 'checkout.stripe.com') {
            // Stripe's own payment page, as a fixture: "Synthetic complete"
            // goes to the session's success_url, as Stripe does.
            const id = url.pathname.slice('/c/'.length)
            const done = new URLSearchParams(
              snapshots.get('checkout-v3-' + id) || ''
            ).get('success_url')!
            // The Worker's logical origin stands for this loopback server.
            expect(done.startsWith(logicalOrigin + '/purchase/' + id)).toBe(
              true
            )
            const back = origin + done.slice(logicalOrigin.length)
            return route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body:
                '<h1>Synthetic Stripe payment, no real card</h1><a href=' +
                JSON.stringify(back) +
                '>Synthetic complete</a>',
            })
          }
          throw new Error('External browser network refused: ' + url.origin)
        })
        const doc = await page.goto(origin + '/')
        const csp = doc!.headers()['content-security-policy']
        expect(csp).toContain('https://js.stripe.com')
        expect(csp).toContain("frame-ancestors 'none'")
        expect(csp).not.toContain('unsafe-eval')
        expect(csp).not.toContain('*')
        await page.getByRole('radio', { name: 'Personal' }).check()
        await page.getByLabel('Account name', { exact: true }).fill('Example')
        await page.getByRole('button', { name: 'Continue to payment' }).click()
        await expect(page.getByRole('alert')).toContainText(
          'Synthetic admission response lost'
        )
        expect(
          await db.prepare('SELECT count(*) n FROM checkout_orders').first('n')
        ).toBe(1)
        expect(sessionCreates).toBe(0)
        const uncertain = await page.evaluate(() =>
          sessionStorage.getItem('purchase-intent')
        )
        await page.reload()
        await page.getByRole('radio', { name: 'Personal' }).check()
        await page.getByLabel('Account name', { exact: true }).fill('Example')
        expect(
          await page.evaluate(() => sessionStorage.getItem('purchase-intent'))
        ).toBe(uncertain)
        await page.getByRole('button', { name: 'Continue to payment' }).click()
        await expect(page).toHaveURL(/\/purchase\/[0-9a-f-]+$/)
        await expect(
          page.getByRole('button', { name: 'Resume this order' })
        ).toBeVisible()
        const order = new URL(page.url()).pathname.split('/').at(-1)!
        const purchaseUrl = page.url()
        await page.getByRole('button', { name: 'Resume this order' }).click()
        // Stripe's own payment page (17 Nov 2026), not a frame.
        await expect(page).toHaveURL('https://checkout.stripe.com/c/' + order)
        await expect(
          page.getByRole('heading', { name: /Synthetic Stripe payment/ })
        ).toBeVisible()
        expect(sessionCreates).toBe(2)
        // The same order page opens the same Stripe session again.
        await page.goto(purchaseUrl)
        await expect(page).toHaveURL('https://checkout.stripe.com/c/' + order)
        expect(sessionCreates).toBe(2)
        expect(
          await db.prepare('SELECT count(*) n FROM checkout_orders').first('n')
        ).toBe(1)
        complete = true
        await page.getByRole('link', { name: 'Synthetic complete' }).click()
        await expect(page).toHaveURL(purchaseUrl)
        await expect(page.getByRole('status')).toHaveText(
          'Payment not confirmed yet. Setup pending.'
        )
        const storage = await page.evaluate(() =>
          JSON.stringify([localStorage, sessionStorage])
        )
        expect(storage).not.toContain('synthetic-private')
        expect(page.url()).not.toContain('synthetic-private')
        const status = await page.evaluate(
          async (id) => (await fetch('/api/orders/' + id)).text(),
          order
        )
        expect(status).not.toContain('synthetic-private')
        expect(
          await db
            .prepare('SELECT paid_at FROM checkout_orders WHERE id = ?')
            .bind(order)
            .first('paid_at')
        ).toBeNull()
        // The account appears while this order remains reloadable.
        account = true
        paid = true
        await db
          .prepare('UPDATE checkout_orders SET account_id = ? WHERE id = ?')
          .bind('c7k2mq', order)
          .run()
        await db
          .prepare(
            "INSERT INTO runner_orders(order_id,state,stage,updated_at) VALUES (?,'halted',1,1)"
          )
          .bind(order)
          .run()
        await page.reload()
        await expect(
          page.getByRole('heading', { name: 'Your agent order' })
        ).toBeVisible()
        await expect(page.getByRole('status')).toContainText(
          'Payment confirmed. Setup stopped.'
        )
        await expect(page.locator('iframe')).toHaveCount(0)
        await page.screenshot({
          path: test.info().outputPath('payment-confirmed-setup-stopped.png'),
          fullPage: true,
        })
        for (const [runner, expected] of [
          ['building', 'Setup in progress.'],
          ['built', 'Setup ready.'],
        ]) {
          await db
            .prepare('UPDATE runner_orders SET state = ? WHERE order_id = ?')
            .bind(runner, order)
            .run()
          await page.reload()
          await expect(page.getByRole('status')).toContainText(expected)
        }
        failed = true
        await page.reload()
        await expect(page.getByRole('status')).toContainText(
          'Payment needs attention. Check this order before trying again.'
        )
        await expect(page.getByRole('status')).not.toContainText(
          'Nothing was charged'
        )
        failed = false
        // Real Create agent entry now leads to authenticated existing-account buy.
        complete = false
        paid = false
        await page.goto(origin + '/')
        await page
          .getByRole('link', { name: 'Create agent', exact: true })
          .click()
        await expect(page).toHaveURL(/\/create-agent$/)
        await page.getByRole('radio', { name: 'Personal' }).check()
        await expect(
          page.getByLabel('Account name', { exact: true })
        ).toHaveCount(0)
        await page.getByRole('button', { name: 'Continue to payment' }).click()
        await expect(page).toHaveURL(/^https:\/\/checkout\.stripe\.com\/c\//)
        const second = new URL(page.url()).pathname.split('/').at(-1)!
        const secondUrl = origin + '/purchase/' + second + '?account=c7k2mq'
        // Navigating away before payment must resume this order, not create another.
        await page.goto(origin + '/create-agent')
        const pendingIntent = await page.evaluate(() =>
          sessionStorage.getItem('purchase-intent')
        )
        expect(JSON.parse(pendingIntent!).order_id).toBe(second)
        await page.getByRole('radio', { name: 'Personal' }).check()
        await page.getByRole('button', { name: 'Continue to payment' }).click()
        await expect(page).toHaveURL('https://checkout.stripe.com/c/' + second)
        expect(sessionCreates).toBe(3)
        complete = true
        await page.getByRole('link', { name: 'Synthetic complete' }).click()
        await expect(page).toHaveURL(secondUrl)
        await page.reload()
        await expect(page.getByRole('status')).toContainText(
          'Payment not confirmed yet.'
        )
        expect(
          await page.evaluate(() => sessionStorage.getItem('purchase-intent'))
        ).toBe(pendingIntent)
        failed = true
        paid = true
        await page.reload()
        await expect(page.getByRole('status')).toContainText(
          'Payment needs attention.'
        )
        expect(
          await page.evaluate(() => sessionStorage.getItem('purchase-intent'))
        ).toBe(pendingIntent)
        failed = false
        await page.reload()
        await expect(page.getByRole('status')).toContainText(
          'Payment confirmed.'
        )
        // A later explicit purchase with exactly the same inputs is a new intent.
        complete = false
        paid = false
        await page.goto(origin + '/create-agent')
        await page.getByRole('radio', { name: 'Personal' }).check()
        await page.getByRole('button', { name: 'Continue to payment' }).click()
        await expect(page).toHaveURL(/^https:\/\/checkout\.stripe\.com\/c\//)
        const third = new URL(page.url()).pathname.split('/').at(-1)!
        expect(third).not.toBe(second)
        expect(
          await db.prepare('SELECT count(*) n FROM checkout_orders').first('n')
        ).toBe(3)
        expect(sessionCreates).toBe(4)
        const thirdUrl = origin + '/purchase/' + third + '?account=c7k2mq'
        complete = true
        paid = true
        await page.goto(secondUrl)
        await expect(page.getByRole('status')).toContainText(
          'Payment confirmed.'
        )
        // Confirming the second order keeps the third order's intent.
        expect(
          JSON.parse(
            (await page.evaluate(() =>
              sessionStorage.getItem('purchase-intent')
            ))!
          ).order_id
        ).toBe(third)
        complete = false
        paid = false
        await page.goto(thirdUrl)
        await expect(page).toHaveURL('https://checkout.stripe.com/c/' + third)
        await page.goto(origin + '/create-agent')
        role = 'member'
        const privateResponse = await page.evaluate(async (id) => {
          const r = await fetch(
            '/api/accounts/c7k2mq/orders/' + id + '/session',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: '{}',
            }
          )
          return { status: r.status, body: await r.text() }
        }, second)
        expect(privateResponse.status).toBe(403)
        expect(privateResponse.body).not.toContain('synthetic-private')
        // A member cannot open the Owner's payment: no redirect to Stripe.
        await page.goto(thirdUrl)
        await expect(page.getByRole('alert')).toBeVisible()
        expect(page.url()).toBe(thirdUrl)
        await expect(page.locator('iframe')).toHaveCount(0)
        expect(sessionCreates).toBe(4)
        expect(violations).toEqual([])
      } finally {
        await context.close()
        await mf.dispose()
      }
    }
  )
}
