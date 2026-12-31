// Prepaid credits, build step 3 of the credits design (12 Nov 2026):
//   POST /api/accounts/:id/topups {sku} -> 201 {topup_id, url} (Owner)
// A top-up is paid once in Stripe Checkout (payment mode, no saved card,
// v0 adds the service fee and Stripe Tax separately). The signed checkout event then adds one
// prepaid commit in Metronome that lasts 2 years. Metronome holds the
// balance and counts use; the ClawRouter budget and the claw day check stop
// use at zero (Metronome never blocks). The owner approved the Metronome live
// plan on 14 Nov 2026; live waits for its key and the GST tax rates.
//
// Contract with the deploy (all or none; missing bindings fail closed):
//   CREDITS_MODE = "sandbox" (a rk_test_/sk_test_ key) or "live" (a
//     restricted rk_live_ key and GST_TAX_RATES); the mode and the key agree"
//   CREDIT_PACKS = JSON [{sku, label, price_id, price_cents, commit_cents}]
//   METRONOME_CONFIG = JSON {rate_card_id, credit_product_id, credit_type_id,
//     and from platform-console metronome-values: ai_product_id,
//     allowance_product_id}
//   secret METRONOME_API_KEY
// plus the checkout bindings (CHECKOUT_DB, STRIPE_*), shared with checkout.ts.
import Stripe from 'stripe'
import { purchaseFromSku, purchasePrefix } from '../src/lib/credit-purchase'
import {
  Rejection,
  australiaRegistered,
  checkoutTax,
  gstRates,
  planAllowance,
  stripeTax,
  type CheckoutEnv,
} from './checkout'
import { consoleData } from './data'
import type { ConsoleDb } from './db'
import { installation } from './installation'

// The Stripe mode the credits run in, or null when the mode, the key and
// the tax rates do not agree. A live top-up takes real money, so it needs
// the GST tax rate for its tax invoice.
export function creditsMode(env: CreditsEnv): boolean | null {
  const key = env.STRIPE_SECRET_KEY || ''
  if (env.CREDITS_MODE === 'sandbox' && /^(?:sk|rk)_test_.+/.test(key))
    return false
  if (
    env.CREDITS_MODE === 'live' &&
    /^rk_live_.+/.test(key) &&
    (stripeTax(env) || gstRates(env))
  )
    return true
  return null
}

export interface CreditsEnv extends CheckoutEnv {
  CREDITS_MODE?: string
  CREDIT_PACKS?: string
  METRONOME_CONFIG?: string
  METRONOME_API_KEY?: string
}
type Pack = {
  sku: string
  label: string
  price_id: string
  price_cents: number
  commit_cents: number
}
type MetronomeConfig = {
  rate_card_id: string
  credit_product_id: string
  credit_type_id: string
  // Explicit whole-AUD shared usage card. Never infer this from the legacy AI product.
  usage_product_id?: string
  // AI use (ClawRouter's router_usage at our cost) and the plan's monthly
  // AI allowance. Both or neither: with neither, no allowance is added.
  ai_product_id?: string
  allowance_product_id?: string
}
// One paid month of a plan: the Stripe invoice and its line's period (ms).
export type PaidMonth = { invoice: string; start: number; end: number }
type TopUp = {
  id: string
  account_id: string
  sku: string
  price_id: string
  price_cents: number
  commit_cents: number
  session_id: string | null
  paid_at: number | null
  commit_id: string | null
}

const METRONOME = 'https://api.metronome.com'
// Paid credits last 2 years (12 Nov 2026).
const LIFE_YEARS = 2
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const reject = (status: number, message: string): never => {
  throw new Rejection(status, message)
}

// Stored on each reservation. Never infer the pricing model from today's
// catalogue or the net value of an already paid inclusive purchase.
export const faceValueSku = 'credits-face-50'

export function packs(env: CreditsEnv): Pack[] {
  let rows: unknown
  try {
    rows = JSON.parse(env.CREDIT_PACKS || '[]')
  } catch {
    return reject(503, 'Credit packs unavailable')
  }
  const whole = (n: unknown) => Number.isSafeInteger(n) && (n as number) > 0
  if (
    !Array.isArray(rows) ||
    rows.some(
      (p) =>
        !p ||
        typeof p.sku !== 'string' ||
        typeof p.label !== 'string' ||
        !/^price_[a-zA-Z0-9]+$/.test(p.price_id) ||
        !whole(p.price_cents) ||
        !whole(p.commit_cents) ||
        p.commit_cents > p.price_cents
    ) ||
    new Set(rows.map((p) => p.sku)).size !== rows.length
  )
    reject(503, 'Credit packs unavailable')
  return rows as Pack[]
}

// The deployed catalogue uses a fixed inclusive price for the credit product.
// In live mode use it only to identify that product. Never sell the legacy
// prices alongside v0, including through a stale client posting an old SKU.
export function salePacks(env: CreditsEnv): Pack[] {
  const catalogue = packs(env)
  if (env.CREDITS_MODE !== 'live') return catalogue
  if (!catalogue.length) return []
  configured(env)
  const reference = catalogue.find((p) => p.sku === 'credits-50')
  if (!stripeTax(env) || !reference || reference.price_cents !== 5000)
    return reject(503, 'Credit price unavailable')
  return [
    { ...reference, sku: purchasePrefix + '5000', label: 'Pay as you go' },
  ]
}

function configured(env: CreditsEnv) {
  let mc: MetronomeConfig | null
  try {
    mc = JSON.parse(env.METRONOME_CONFIG || 'null')
  } catch {
    mc = null
  }
  const live = creditsMode(env)
  const data = consoleData(env)
  if (
    live === null ||
    !data ||
    !env.STRIPE_WEBHOOK_SECRET ||
    !env.METRONOME_API_KEY ||
    (!env.CHECKOUT_ORIGIN?.startsWith('https://') &&
      !(live === false && env.CHECKOUT_ORIGIN === 'http://127.0.0.1:32886')) ||
    !mc ||
    !UUID.test(mc.rate_card_id) ||
    !UUID.test(mc.credit_product_id) ||
    !UUID.test(mc.credit_type_id) ||
    (mc.usage_product_id !== undefined &&
      (!UUID.test(mc.usage_product_id) ||
        mc.usage_product_id === mc.credit_product_id ||
        mc.ai_product_id != null)) ||
    (mc.ai_product_id == null) !== (mc.allowance_product_id == null) ||
    (mc.ai_product_id != null && !UUID.test(mc.ai_product_id)) ||
    (mc.allowance_product_id != null && !UUID.test(mc.allowance_product_id))
  )
    reject(503, 'Credits are not configured')
  return {
    live: live!,
    db: data!.system(),
    mc: mc!,
    stripe: new Stripe(env.STRIPE_SECRET_KEY!, {
      httpClient: Stripe.createFetchHttpClient(),
      maxNetworkRetries: 0,
      timeout: 10000,
    }),
    metronome: metronomeClient(env.METRONOME_API_KEY!),
  }
}

// A thin Metronome client: one call, no retry, never echoes the body.
export function metronomeClient(key: string) {
  return async (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown
  ): Promise<{ status: number; data: unknown }> => {
    const res = await fetch(METRONOME + path, {
      method,
      redirect: 'manual',
      headers: {
        authorization: 'Bearer ' + key,
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    })
    const text = await res.text()
    let data: unknown
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    return { status: res.status, data }
  }
}
type Metronome = ReturnType<typeof metronomeClient>

// Read one field from a provider answer without trusting its shape.
const at = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>(
    (o, k) =>
      o && typeof o === 'object'
        ? (o as Record<string | number, unknown>)[k]
        : undefined,
    value
  )
const text = (value: unknown) =>
  typeof value === 'string' && value ? value : undefined
const rows = (value: unknown) => (Array.isArray(value) ? value : [])

const hour = (ms: number) => {
  const d = new Date(ms)
  d.setUTCMinutes(0, 0, 0)
  return d
}

type ProviderReply = Awaited<ReturnType<Metronome>>

function unavailable(): never {
  return reject(503, 'Credits provider unavailable')
}

// Never interpret missing data, a second result or a cursor as an empty list.
function single(reply: ProviderReply, requireCursor = false) {
  const data = at(reply.data, 'data')
  if (
    reply.status !== 200 ||
    !Array.isArray(data) ||
    data.length > 1 ||
    (requireCursor && at(reply.data, 'next_page') !== null) ||
    at(reply.data, 'cursor') != null ||
    at(reply.data, 'next_page') != null ||
    (data.length && !text(at(data[0], 'id')))
  )
    unavailable()
  return data[0] as unknown
}

function active(record: unknown, now: number) {
  const start = Date.parse(text(at(record, 'starting_at')) ?? '')
  const end = at(record, 'ending_before')
  return start <= now && (end == null || now < Date.parse(text(end) ?? ''))
}

// Metronome may serialize an empty default schedule on prepaid grants.
// Reject invoice items and unknown schedule fields even on the shared meter.
function noInvoiceSchedule(schedule: unknown) {
  if (schedule == null) return true
  const items = at(schedule, 'schedule_items')
  return (
    typeof schedule === 'object' &&
    !Array.isArray(schedule) &&
    Object.keys(schedule).every((key) =>
      ['credit_type', 'schedule_items', 'do_not_invoice'].includes(key)
    ) &&
    at(schedule, 'do_not_invoice') === false &&
    Array.isArray(items) &&
    items.length === 0
  )
}

function checkContract(
  record: unknown,
  customer: string,
  mc: MetronomeConfig,
  now: number
) {
  const id = text(at(record, 'id'))
  const commits = at(record, 'commits')
  const credits = at(record, 'credits') ?? []
  if (
    !Array.isArray(commits) ||
    !Array.isArray(credits) ||
    !Array.isArray(at(record, 'transitions')) ||
    !Array.isArray(at(record, 'scheduled_charges')) ||
    commits.some(
      (c) =>
        at(c, 'type') !== 'PREPAID' ||
        !noInvoiceSchedule(at(c, 'invoice_schedule')) ||
        at(c, 'invoice_contract') != null
    ) ||
    credits.some((c) => at(c, 'invoice_schedule') != null)
  )
    unavailable()
  if (
    !id ||
    at(record, 'customer_id') !== customer ||
    at(record, 'rate_card_id') !== mc.rate_card_id ||
    !active(record, now) ||
    [
      'archived_at',
      'minimum_config',
      'hierarchy_configuration',
      'billing_provider_configuration',
      'customer_billing_provider_configuration',
      'prepaid_balance_threshold_configuration',
      'spend_threshold_configuration',
    ].some((k) => at(record, k) != null) ||
    [
      'usage_filter',
      'credit_type_conversion_schedules',
      'discounts',
      'billing_provider_configuration_schedule',
      'scheduled_charges',
      'subscriptions',
      'recurring_commits',
      'recurring_credits',
      'transitions',
      'professional_services',
    ].some(
      (k) =>
        at(record, k) != null &&
        (!Array.isArray(at(record, k)) || rows(at(record, k)).length)
    ) ||
    Object.values(at(record, 'has_more') ?? {}).some((v) => v !== false)
  )
    unavailable()
  if (mc.usage_product_id) {
    const schedule = at(record, 'usage_statement_schedule')
    const anchor = text(at(schedule, 'billing_anchor_date')) ?? ''
    if (
      !UUID.test(id) ||
      !Array.isArray(at(record, 'usage_filter')) ||
      at(schedule, 'minimum_config') != null ||
      id === customer ||
      !['MONTHLY', 'monthly'].includes(text(at(schedule, 'frequency')) ?? '') ||
      !/^\d{4}-\d{2}-01T00:00:00(?:\.0+)?(?:Z|\+00:00)$/.test(anchor) ||
      !Number.isFinite(Date.parse(anchor))
    )
      unavailable()
  }
  return id
}

async function checkEntitlement(
  metronome: Metronome,
  customer: string,
  contract: string,
  mc: MetronomeConfig,
  now: number
) {
  const reply = await metronome(
    'POST',
    '/v1/contracts/getContractRateSchedule',
    {
      customer_id: customer,
      contract_id: contract,
      at: new Date(now).toISOString(),
      selectors: [{ product_id: mc.usage_product_id }],
    }
  )
  const data = at(reply.data, 'data')
  if (
    reply.status !== 200 ||
    !Array.isArray(data) ||
    data.length !== 1 ||
    at(reply.data, 'cursor') != null ||
    at(reply.data, 'next_page') != null
  )
    unavailable()
  const row = data[0] as unknown
  const rate = at(row, 'override_rate') ?? at(row, 'list_rate')
  const noGroups = (value: unknown) =>
    value == null ||
    (typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  if (
    at(row, 'product_id') !== mc.usage_product_id ||
    at(row, 'rate_card_id') !== mc.rate_card_id ||
    at(row, 'entitled') !== true ||
    !active(row, now) ||
    !noGroups(at(row, 'pricing_group_values')) ||
    !noGroups(at(rate, 'pricing_group_values')) ||
    (at(row, 'billing_frequency') !== undefined &&
      at(row, 'billing_frequency') !== 'MONTHLY') ||
    at(row, 'minimum_config') != null ||
    at(rate, 'rate_type') !== 'FLAT' ||
    at(rate, 'price') !== 1 ||
    at(rate, 'minimum_config') != null ||
    (at(rate, 'tiers') != null &&
      (!Array.isArray(at(rate, 'tiers')) || rows(at(rate, 'tiers')).length)) ||
    at(rate, 'credit_type', 'id') !== mc.credit_type_id ||
    !['AUD', 'AUD (dollars)'].includes(
      text(at(rate, 'credit_type', 'name')) ?? ''
    )
  )
    unavailable()
}

// Resolve the alias and inspect all non-archived contracts before creation.
// A manual contract has no Console uniqueness key. Only reuse an exact match.
export async function ensureContract(
  db: ConsoleDb,
  metronome: Metronome,
  mc: MetronomeConfig,
  accountId: string,
  now: number
): Promise<{ customer: string; contract: string }> {
  return resolveContract(db, metronome, mc, accountId, now, null)
}

type Pin = { accountId: string; customer: string; contract: string }

// Internal operator only. Supply the approved immutable account binding and
// the uncached system database. No create, contract edit or funding here.
export async function linkExistingContract(
  db: ConsoleDb,
  metronome: Metronome,
  mc: MetronomeConfig,
  pin: Readonly<Pin>,
  now: number
) {
  const { accountId, customer, contract } = pin
  const ids = [
    customer,
    contract,
    mc.rate_card_id,
    mc.credit_product_id,
    mc.credit_type_id,
    mc.usage_product_id,
  ]
  if (
    typeof accountId !== 'string' ||
    !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(accountId) ||
    accountId === installation.excludedPayer ||
    !ids.every((id) => typeof id === 'string' && UUID.test(id)) ||
    new Set(ids).size !== ids.length ||
    mc.ai_product_id != null ||
    mc.allowance_product_id != null
  )
    unavailable()
  return resolveContract(db, metronome, mc, accountId, now, {
    accountId,
    customer,
    contract,
  })
}

async function resolveContract(
  db: ConsoleDb,
  metronome: Metronome,
  mc: MetronomeConfig,
  accountId: string,
  now: number,
  pin: Pin | null
) {
  const link = () =>
    db
      .prepare('SELECT * FROM credit_accounts WHERE account_id = ?')
      .bind(accountId)
      .first<{
        metronome_customer_id: string
        metronome_contract_id: string | null
      }>()
  const row = await link()
  if (row?.metronome_contract_id && !mc.usage_product_id)
    return {
      customer: row.metronome_customer_id,
      contract: row.metronome_contract_id,
    }
  const found = single(
    await metronome(
      'GET',
      '/v1/customers?ingest_alias=' + encodeURIComponent(accountId)
    ),
    true
  )
  let customer = text(at(found, 'id'))
  if (customer) {
    const aliases = at(found, 'ingest_aliases')
    if (
      !Array.isArray(aliases) ||
      aliases.length !== 1 ||
      aliases[0] !== accountId ||
      at(found, 'archived_at') != null ||
      (row && row.metronome_customer_id !== customer)
    )
      unavailable()
  } else {
    if (row || pin) unavailable()
    const made = await metronome('POST', '/v1/customers', {
      name: accountId,
      ingest_aliases: [accountId],
    })
    customer = text(at(made.data, 'data', 'id'))
    if (made.status !== 200 || !customer) unavailable()
  }
  if (
    (mc.usage_product_id && !UUID.test(customer)) ||
    (pin && customer !== pin.customer)
  )
    unavailable()
  if (
    mc.usage_product_id &&
    (await db
      .prepare(
        'SELECT account_id FROM credit_accounts WHERE account_id <> ? AND (lower(trim(account_id)) = ? OR lower(trim(metronome_customer_id)) = ?) LIMIT 1'
      )
      .bind(accountId, accountId, customer)
      .first())
  )
    unavailable()
  const list = async () =>
    single(
      await metronome('POST', '/v2/contracts/list', {
        customer_id: customer,
        include_archived: false,
      })
    )
  let record = await list()
  let contract: string | undefined
  if (!record) {
    if (pin || row?.metronome_contract_id) unavailable()
    const starting_at = hour(now).toISOString()
    const made = await metronome('POST', '/v1/contracts/create', {
      customer_id: customer,
      rate_card_id: mc.rate_card_id,
      starting_at,
      uniqueness_key: 'credits-' + accountId,
      ...(mc.usage_product_id && {
        usage_statement_schedule: {
          frequency: 'MONTHLY',
          day: 'FIRST_OF_MONTH',
        },
        overrides: [
          { product_id: mc.usage_product_id, starting_at, entitled: true },
        ],
      }),
    })
    if (made.status === 200) {
      contract = text(at(made.data, 'data', 'id'))
      if (!contract) unavailable()
    } else if (made.status !== 409) unavailable()
    if (mc.usage_product_id || !contract) record = await list()
  }
  if (record || mc.usage_product_id || !contract) {
    const checked = checkContract(record, customer, mc, now)
    if (contract && checked !== contract) unavailable()
    contract = checked
  }
  if (
    !contract ||
    (pin && pin.contract !== contract) ||
    (row?.metronome_contract_id && row.metronome_contract_id !== contract)
  )
    unavailable()
  if (mc.usage_product_id)
    await checkEntitlement(metronome, customer, contract, mc, now)
  if (
    pin &&
    (rows(at(record, 'commits')).length || rows(at(record, 'credits')).length)
  )
    unavailable()
  // Keep both provider IDs together. Do not replace another binding, including
  // a concurrently completed first purchase or a differently cased duplicate.
  if (!row?.metronome_contract_id) {
    const statement = mc.usage_product_id
      ? db
          .prepare(
            `INSERT INTO credit_accounts(account_id, metronome_customer_id, metronome_contract_id)
       SELECT ?, ?, ? WHERE NOT EXISTS (
         SELECT 1 FROM credit_accounts WHERE account_id <> ? AND
         (lower(trim(account_id)) = ? OR lower(trim(metronome_customer_id)) = ? OR lower(trim(metronome_contract_id)) = ?))
       ON CONFLICT(account_id) DO UPDATE SET metronome_contract_id = excluded.metronome_contract_id
       WHERE credit_accounts.metronome_customer_id = excluded.metronome_customer_id AND credit_accounts.metronome_contract_id IS NULL`
          )
          .bind(
            accountId,
            customer,
            contract,
            accountId,
            accountId,
            customer,
            contract
          )
      : db
          .prepare(
            `INSERT INTO credit_accounts(account_id, metronome_customer_id, metronome_contract_id)
       VALUES (?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET metronome_contract_id = excluded.metronome_contract_id
       WHERE credit_accounts.metronome_customer_id = excluded.metronome_customer_id AND credit_accounts.metronome_contract_id IS NULL`
          )
          .bind(accountId, customer, contract)
    await statement.run()
  }
  const saved = await link()
  if (
    saved?.metronome_customer_id !== customer ||
    saved.metronome_contract_id !== contract
  )
    unavailable()
  if (
    mc.usage_product_id &&
    (await db
      .prepare(
        'SELECT account_id FROM credit_accounts WHERE account_id <> ? AND (lower(trim(metronome_contract_id)) = ? OR lower(trim(metronome_customer_id)) = ?) LIMIT 1'
      )
      .bind(accountId, contract, customer)
      .first())
  )
    unavailable()
  return { customer, contract }
}

// A paid plan order gives its account a Metronome customer and contract at once,
// not only at the first top-up: the ClawRouter meter names the account by
// its ingest alias, so a plan-only account needs a customer for its use.
// Not configured (no Metronome, or a Stripe key of the other mode): nothing.
// A Metronome failure of the contract never fails the plan's webhook; the
// next paid invoice or the first top-up makes them. Safe to repeat
// (ensureContract). An order with no account yet is skipped.
//
// A paid month of a plan with an AI allowance (catalogue
// router_budget_aud_month) also adds that month's allowance: one credit for
// the invoice's period, used only by AI use, and used before any top-up
// (priority 1; top-ups are 10). Metronome counts AI use at our cost, the
// same unit as the ClawRouter stop, so the two agree (16 Nov 2026:
// the customer sees only the share used). The invoice ID is the uniqueness
// key, so a repeat adds nothing. A paid month must not lose its allowance:
// if it cannot be added, this throws 503 and Stripe sends the event again.
export async function meterOrder(
  env: CreditsEnv,
  orderId: string,
  month?: PaidMonth,
  now = Date.now()
): Promise<'made' | 'skipped' | 'failed'> {
  let c: ReturnType<typeof configured>
  try {
    c = configured(env)
  } catch {
    return 'skipped'
  }
  let owner: { account_id: string | null; sku: string } | null = null
  try {
    owner = await c.db
      .prepare('SELECT account_id, sku FROM checkout_orders WHERE id = ?')
      .bind(orderId)
      .first<{ account_id: string | null; sku: string }>()
    if (!owner?.account_id) return 'skipped'
    const ids = await ensureContract(
      c.db,
      c.metronome,
      c.mc,
      owner.account_id,
      now
    )
    const amount = allowanceDue(env, c.mc, owner.sku)
    if (month && amount)
      await addAllowance(c.metronome, c.mc, ids, month, amount)
    return 'made'
  } catch {
    if (month && owner?.account_id && allowanceDue(env, c.mc, owner.sku))
      reject(503, 'AI allowance not added yet')
    return 'failed'
  }
}

function allowanceDue(env: CreditsEnv, mc: MetronomeConfig, sku: string) {
  return mc.ai_product_id && mc.allowance_product_id
    ? planAllowance(env, sku)
    : null
}

async function addAllowance(
  metronome: Metronome,
  mc: MetronomeConfig,
  ids: { customer: string; contract: string },
  month: PaidMonth,
  amount: number
) {
  const start = hour(month.start)
  const end = hour(month.end)
  if (end <= start) reject(502, 'The paid month has no period')
  const edit = await metronome('POST', '/v2/contracts/edit', {
    customer_id: ids.customer,
    contract_id: ids.contract,
    uniqueness_key: 'allowance-' + month.invoice,
    add_credits: [
      {
        product_id: mc.allowance_product_id,
        name: 'AI allowance ' + month.invoice,
        priority: 1,
        applicable_product_ids: [mc.ai_product_id],
        access_schedule: {
          credit_type_id: mc.credit_type_id,
          schedule_items: [
            {
              amount,
              starting_at: start.toISOString(),
              ending_before: end.toISOString(),
            },
          ],
        },
      },
    ],
  })
  // 409: this invoice's allowance is already there.
  if (edit.status !== 200 && edit.status !== 409)
    reject(503, 'AI allowance not added yet')
}

// The Owner starts a top-up. The row comes first, so a lost Stripe answer
// replays the same session (Stripe idempotency key) and never a second one.
export async function createTopUp(
  env: CreditsEnv,
  input: { accountId: string; uid: string; sku: string }
): Promise<{ topup_id: string; url: string }> {
  const { db, stripe, live } = configured(env)
  const quote = purchaseFromSku(input.sku)
  if (input.sku.startsWith(purchasePrefix) && (!quote || !stripeTax(env)))
    reject(400, 'Invalid credit purchase')
  const pack = salePacks(env).find(
    (p) => p.sku === (quote ? purchasePrefix + '5000' : input.sku)
  )
  if (!pack) reject(400, 'Select an available credit pack')
  // Stripe Tax collects GST only where we are registered (checkout.ts).
  if (live && stripeTax(env) && !(await australiaRegistered(stripe)))
    reject(503, 'Credits are not configured')
  const face = pack!.sku === faceValueSku || !!quote
  if (
    face &&
    ((live && !quote) ||
      !stripeTax(env) ||
      pack!.price_cents !== 5000 ||
      (!live && pack!.commit_cents !== 5000))
  )
    reject(503, 'Credit price unavailable')
  const price = await stripe.prices.retrieve(pack!.price_id)
  if (
    price.livemode !== live ||
    !price.active ||
    price.type !== 'one_time' ||
    price.currency !== 'aud' ||
    price.unit_amount !== pack!.price_cents ||
    (face &&
      (price.id !== pack!.price_id ||
        price.tax_behavior !== (live ? 'inclusive' : 'exclusive')))
  )
    reject(503, 'Credit price unavailable')
  if (
    quote &&
    (typeof price.product !== 'string' ||
      !/^prod_[A-Za-z0-9]+$/.test(price.product))
  )
    reject(503, 'Credit product unavailable')
  const id = crypto.randomUUID()
  await db
    .prepare(
      'INSERT INTO credit_topups(id, account_id, created_by, sku, price_id, price_cents, commit_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(
      id,
      input.accountId,
      input.uid,
      input.sku,
      quote ? (price.product as string) : pack!.price_id,
      quote?.subtotal ?? pack!.price_cents,
      quote?.amount ?? pack!.commit_cents,
      Date.now()
    )
    .run()
  const tax = checkoutTax(env, face ? 'exclusive' : 'inclusive')
  const session = await stripe.checkout.sessions.create(
    {
      mode: 'payment',
      line_items: quote
        ? [
            {
              quantity: 1,
              price_data: {
                currency: 'aud',
                product: price.product as string,
                tax_behavior: 'exclusive',
                unit_amount: quote.amount,
              },
            },
            {
              quantity: 1,
              price_data: {
                currency: 'aud',
                product_data: {
                  name: 'Service fee (' + quote.percent + '%)',
                  metadata: { credit_fee: id },
                },
                tax_behavior: 'exclusive',
                unit_amount: quote.fee,
              },
            },
          ]
        : [{ price: pack!.price_id, quantity: 1, ...tax.line }],
      ...tax.session,
      client_reference_id: id,
      metadata: { topup_id: id, account_id: input.accountId },
      payment_intent_data: {
        metadata: { topup_id: id, account_id: input.accountId },
      },
      // A tax invoice for the GST collected now (cash basis).
      invoice_creation: { enabled: true },
      // Adaptive pricing showed US dollars in the sandbox proof.
      adaptive_pricing: { enabled: false },
      success_url: env.CHECKOUT_ORIGIN + '/?topup=' + id,
      cancel_url: env.CHECKOUT_ORIGIN + '/?topup=' + id,
    },
    { idempotencyKey: 'topup-v1-' + id }
  )
  if (
    session.livemode !== live ||
    !session.url ||
    new URL(session.url).origin !== 'https://checkout.stripe.com'
  )
    reject(502, 'Unexpected provider answer')
  await db
    .prepare('UPDATE credit_topups SET session_id = ? WHERE id = ?')
    .bind(session.id, id)
    .run()
  return { topup_id: id, url: session.url! }
}

// The webhook's top-up branch. The signed event only names the top-up:
// every fact is read again from Stripe before Metronome is told.
export async function creditEvent(
  env: CreditsEnv,
  event: Stripe.Event
): Promise<void> {
  const { db, stripe, metronome, mc, live: mode } = configured(env)
  const session = event.data.object as Stripe.Checkout.Session
  const topupId = session.metadata?.topup_id
  if (!topupId || !UUID.test(topupId)) reject(400, 'Missing top-up reference')
  const row = await db
    .prepare('SELECT * FROM credit_topups WHERE id = ?')
    .bind(topupId!)
    .first<TopUp>()
  if (!row || row.session_id !== session.id) reject(400, 'Unknown top-up')
  await db
    .prepare(
      'INSERT INTO credit_events(event_id, topup_id, type, received_at) VALUES (?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING'
    )
    .bind(event.id, topupId!, event.type, Date.now())
    .run()
  if (row!.commit_id) return
  const quote = purchaseFromSku(row!.sku)
  if (row!.sku.startsWith(purchasePrefix) && !quote)
    reject(502, 'Unknown credit purchase')
  const face = row!.sku === faceValueSku || !!quote
  const live = await stripe.checkout.sessions.retrieve(
    row!.session_id!,
    quote
      ? { expand: ['line_items.data.price.product'] }
      : face
        ? { expand: ['line_items'] }
        : {}
  )
  if (
    live.livemode !== mode ||
    live.mode !== 'payment' ||
    live.metadata?.topup_id !== row!.id ||
    live.currency !== 'aud' ||
    (!face && live.amount_total !== row!.price_cents)
  )
    reject(502, 'Provider top-up mismatch')
  if (live.payment_status !== 'paid') {
    if (event.type === 'checkout.session.async_payment_failed')
      await db
        .prepare(
          'UPDATE credit_topups SET failed_at = ? WHERE id = ? AND failed_at IS NULL'
        )
        .bind(Date.now(), row!.id)
        .run()
    return
  }
  const paidAt = row!.paid_at ?? Date.now()
  if (face) {
    const items = live.line_items?.data ?? []
    const line = items[0]
    const validLines = quote
      ? validPurchaseLines(
          items,
          row!.price_id,
          row!.id,
          quote,
          live.amount_total
        )
      : items.length === 1 &&
        line?.price?.id === row!.price_id &&
        line.price.tax_behavior === 'exclusive' &&
        line.quantity === 1 &&
        line.amount_subtotal === row!.price_cents &&
        line.amount_total === live.amount_total
    const tax = live.total_details?.amount_tax
    if (
      (mode && !quote) ||
      !stripeTax(env) ||
      row!.commit_cents !== (quote?.amount ?? 5000) ||
      row!.price_cents !== (quote?.subtotal ?? 5000) ||
      live.id !== row!.session_id ||
      live.client_reference_id !== row!.id ||
      live.metadata?.account_id !== row!.account_id ||
      live.status !== 'complete' ||
      live.automatic_tax?.enabled !== true ||
      live.automatic_tax.status !== 'complete' ||
      live.line_items?.has_more !== false ||
      !validLines ||
      live.amount_subtotal !== row!.price_cents ||
      live.total_details?.amount_discount !== 0 ||
      live.total_details.amount_shipping !== 0 ||
      tax == null ||
      !Number.isSafeInteger(tax) ||
      tax < 0 ||
      live.amount_total !== row!.price_cents + tax
    )
      reject(502, 'Provider top-up mismatch')
  }
  // Older inclusive purchases retain their original tax treatment.
  const commit = face
    ? row!.commit_cents
    : stripeTax(env)
      ? row!.price_cents - (live.total_details?.amount_tax ?? 0)
      : row!.commit_cents
  if (!Number.isInteger(commit) || commit <= 0 || commit > row!.price_cents)
    reject(502, 'Provider top-up mismatch')
  await db
    .prepare(
      'UPDATE credit_topups SET paid_at = ?, commit_cents = ? WHERE id = ? AND paid_at IS NULL'
    )
    .bind(paidAt, commit, row!.id)
    .run()
  await addCommit(db, metronome, mc, { ...row!, commit_cents: commit }, paidAt)
}

export async function addCommit(
  db: ConsoleDb,
  metronome: Metronome,
  mc: MetronomeConfig,
  row: TopUp,
  paidAt: number
) {
  const { customer, contract } = await ensureContract(
    db,
    metronome,
    mc,
    row.account_id,
    paidAt
  )
  const start = hour(paidAt)
  const end = new Date(start)
  end.setUTCFullYear(end.getUTCFullYear() + LIFE_YEARS)
  const name = 'Top-up ' + row.id
  // No invoice schedule: Stripe Checkout took the money, so Metronome must
  // not bill it again. The uniqueness key makes a repeat answer 409.
  const edit = await metronome('POST', '/v2/contracts/edit', {
    customer_id: customer,
    contract_id: contract,
    uniqueness_key: 'topup-' + row.id,
    add_commits: [
      {
        product_id: mc.credit_product_id,
        type: 'PREPAID',
        priority: 10,
        name,
        access_schedule: {
          credit_type_id: mc.credit_type_id,
          schedule_items: [
            {
              amount: row.commit_cents / 100,
              starting_at: start.toISOString(),
              ending_before: end.toISOString(),
            },
          ],
        },
      },
    ],
  })
  let commitId: string | undefined
  if (edit.status === 200)
    commitId = text(at(edit.data, 'data', 'edit', 'add_commits', 0, 'id'))
  else if (edit.status === 409) {
    const got = await metronome('POST', '/v2/contracts/get', {
      customer_id: customer,
      contract_id: contract,
    })
    commitId = text(
      at(
        rows(at(got.data, 'data', 'commits')).find(
          (c) => at(c, 'name') === name
        ),
        'id'
      )
    )
  }
  if (!commitId) reject(503, 'Credit not added yet')
  await db
    .prepare(
      'UPDATE credit_topups SET commit_id = ? WHERE id = ? AND commit_id IS NULL'
    )
    .bind(commitId!, row.id)
    .run()
}

export function validPurchaseLines(
  items: Stripe.LineItem[],
  product: string,
  id: string,
  quote: NonNullable<ReturnType<typeof purchaseFromSku>>,
  total: number | null
) {
  if (
    items.length !== 2 ||
    !items.every(
      (item) =>
        item.quantity === 1 &&
        item.currency === 'aud' &&
        item.price?.tax_behavior === 'exclusive' &&
        item.price.unit_amount === item.amount_subtotal &&
        item.amount_discount === 0 &&
        item.amount_total === item.amount_subtotal + item.amount_tax
    )
  )
    return false
  const credit = items.find(
    (item) =>
      typeof item.price?.product === 'object' &&
      item.price.product.id === product
  )
  const fee = items.find((item) => {
    const p = item.price?.product
    return (
      p &&
      typeof p === 'object' &&
      !p.deleted &&
      p.id !== product &&
      p.metadata?.credit_fee === id
    )
  })
  return (
    credit?.amount_subtotal === quote.amount &&
    fee?.amount_subtotal === quote.fee &&
    credit.amount_total + fee.amount_total === total
  )
}
