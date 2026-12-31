import bindings from './hosted-bindings.json'

// Source-only interface for an approved nonproduction owner. All operations
// must be idempotent by run, reject foreign resources and resolve secrets
// inside the test vault. No provider credentials or deployment driver here.
export type TestRun = Readonly<{
  run: string
  name: string
  origin: string
  start: number
  expires: number
}>
type Owner = {
  verifyIsolation(t: TestRun): Promise<boolean>
  scheduleCleanup(t: TestRun): Promise<void>
  createPrivateD1(t: TestRun, schema: readonly string[]): Promise<string>
  createClosedWorker(
    t: TestRun,
    config: ReturnType<typeof workerConfig>
  ): Promise<void>
  createStripeTestDestination(
    t: TestRun,
    events: readonly string[]
  ): Promise<void>
  bindDedicatedSecrets(t: TestRun, names: readonly string[]): Promise<void>
  verifyBindings(t: TestRun): Promise<boolean>
  openTestPath(t: TestRun, path: string): Promise<void>
  closeTestPath(t: TestRun): Promise<void>
  disableTestDestination(t: TestRun): Promise<void>
  reconcile(t: TestRun): Promise<boolean>
  removeTestDestination(t: TestRun): Promise<void>
  removeWorker(t: TestRun): Promise<void>
  revokeDedicatedSecrets(t: TestRun): Promise<void>
  removeD1(t: TestRun): Promise<void>
  verifyAbsent(t: TestRun): Promise<boolean>
}
const path = '/stripe/credits/sandbox'
// Relative to ui/. No routes, account defaults, inherited environments,
// preview URLs, assets, queues or plaintext secrets in this configuration.
function workerConfig(t: TestRun, id: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))
    throw Error('Missing private D1')
  return {
    name: t.name,
    main: 'worker/billing/hosted-credits.ts',
    compatibility_date: '2026-10-01',
    compatibility_flags: ['nodejs_compat'],
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: false },
    d1_databases: [
      { binding: bindings.database, database_name: t.name, database_id: id },
    ],
  }
}
function valid(t: TestRun) {
  const u = new URL(t.origin)
  return (
    /^[a-f0-9]{24}$/.test(t.run) &&
    t.name === 'credit-test-' + t.run &&
    u.protocol === 'https:' &&
    u.origin === t.origin &&
    u.hostname.startsWith(t.name + '.') &&
    Number.isSafeInteger(t.start) &&
    t.expires === t.start + 3600000
  )
}
// The independent scheduled job retries this same cleanup after interruption.
// Preserve evidence and the DB whenever provider outcomes are unknown.
export async function teardown(owner: Owner, t: TestRun) {
  if (!valid(t) || !(await owner.verifyIsolation(t)))
    throw Error('Unverified scope')
  const stopped = await Promise.allSettled([
    owner.closeTestPath(t),
    owner.disableTestDestination(t),
  ])
  if (
    stopped.some((r) => r.status !== 'fulfilled') ||
    !(await owner.reconcile(t))
  )
    throw Error('Reconciliation required')
  await owner.removeTestDestination(t)
  await owner.removeWorker(t)
  await owner.revokeDedicatedSecrets(t)
  await owner.removeD1(t)
  if (!(await owner.verifyAbsent(t))) throw Error('Cleanup incomplete')
}

export async function rehearse(
  owner: Owner,
  isolatedDomain: string,
  operator: (t: TestRun) => Promise<void>
) {
  const run = crypto.randomUUID().replaceAll('-', '').slice(0, 24)
  const name = 'credit-test-' + run
  const start = Date.now()
  const t = Object.freeze({
    run,
    name,
    origin: 'https://' + name + '.' + isolatedDomain,
    start,
    expires: start + 3600000,
  })
  if (!valid(t) || !(await owner.verifyIsolation(t)))
    throw Error('Unverified scope')
  await owner.scheduleCleanup(t)
  try {
    const id = await owner.createPrivateD1(t, [
      'migrations/0004_credit_topups.sql',
      'billing/credit-sandbox.sql',
      'migrations/0006_credit_usage.sql',
    ])
    await owner.createClosedWorker(t, workerConfig(t, id))
    await owner.createStripeTestDestination(t, [
      'checkout.session.completed',
      'checkout.session.async_payment_succeeded',
      'checkout.session.async_payment_failed',
    ])
    await owner.bindDedicatedSecrets(t, bindings.secrets)
    if (!(await owner.verifyBindings(t)) || Date.now() >= t.expires)
      throw Error('Invalid test bindings')
    await owner.openTestPath(t, path)
    await operator(t)
  } finally {
    await teardown(owner, t)
  }
}
