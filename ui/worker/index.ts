// The console Worker: static assets, plus a few JSON routes under /api/.
// Contract with the private platform deploy (README, "Deploy"):
//   vars ACCESS_TEAM_DOMAIN, ACCESS_AUD (the staff paths' Access app),
//   ACCOUNTS_URL (optional)
//   KV binding CLAWS, key "claws"
//   customer accounts (optional, all or none): vars KEYCLOAK_ADMIN_ORIGIN,
//   KEYCLOAK_ISSUER, KEYCLOAK_CLIENT_ID, CONSOLE_ORIGIN; secrets
//   KEYCLOAK_CLIENT_SECRET, KEYCLOAK_ACCESS_CLIENT_ID,
//   KEYCLOAK_ACCESS_CLIENT_SECRET (keycloak.ts)
//   order runner API (optional): var RUNNER_ACCESS_AUD, secret
//   RUNNER_CLIENT_ID, and the D1 CHECKOUT_DB (runner.ts)
//   box connector API (optional): var CONNECTOR_ACCESS_AUD and the D1
//   CHECKOUT_DB (connector-api.ts)
//   staff step-up (optional): var STEP_UP_AUD (staff.ts); unset, staff big
//   actions answer 404
//   error reports (optional): var SENTRY_DSN (errors.ts)
//   box export downloads (optional): R2 binding BOX_EXPORTS (routes/backups.ts)
//   support desk (optional): vars CHATWOOT_URL, CHATWOOT_WEBSITE_TOKEN,
//   secret CHATWOOT_IDENTITY_KEY (support-desk.ts)
//   sign-in (platform#1927): KEYCLOAK_ISSUER and KEYCLOAK_CLIENT_SECRET (the
//   cookie key) turn on the console's own Keycloak sign-in (signin.ts);
//   rate limit AUTH_LIMITER (optional)
import { AccessError, verifyAccess, type Identity } from './access'
import {
  activityFeatures,
  boundActivity,
  type ActivityBinding,
} from './account/activity-binding'
import { withAppearances } from './agent-appearance'
import { HttpError } from './authz'
import {
  connectTrial,
  gatewayPath,
  boxPath,
  type RelayBindings,
} from './billing/target2-relay'
import { boxStatuses, type BoxStatusEnv } from './box-status'
import { handleCancelFeedback } from './cancel-feedback'
import { chatwootClaimsConfig } from './chatwoot-claims'
import { handleChatwootInbound } from './chatwoot-inbound'
import { chatwootProvisionConfig } from './chatwoot-provision'
import { chatwootStatusConfigured } from './chatwoot-status'
import { CHATWOOT_INBOUND_CRON, flushChatwootInbound } from './chatwoot-sync'
import {
  handleCheckout,
  flushCheckoutOutbox,
  type CheckoutEnv,
} from './checkout'
import { clawsFor, parseClaws } from './claws'
import { handleConnector, type ConnectorEnv } from './connector-api'
import { consoleRoute, pilotAccount, type ConsolePilot } from './console-pilot'
import type { CreditsEnv } from './credits'
import { consoleData, pgBackupData } from './data'
import { WritesPaused } from './db'
import { handleErrorReport, reportWorkerError, type ErrorsEnv } from './errors'
import {
  boundAccount,
  boundInventory,
  type InventoryBinding,
  inventoryRoute,
  inventoryAccount,
  type InventoryServices,
} from './gateways/inventory-access'
import { withPrimary, replacePrimary } from './home-agent'
import { installation } from './installation'
import {
  ConflictError,
  KeycloakError,
  directoryFrom,
  type AccountsDirectory,
  type KeycloakEnv,
} from './keycloak'
import { BACKUP_CRON, nightly } from './pg/backup'
import type { GrantPolicy } from './pg/member-grants'
import { handleAccountName } from './routes/account-name'
import { handleAccounts } from './routes/accounts'
import { handleActivity } from './routes/activity'
import { claimAdoptedOrders, handleAdoptions } from './routes/adoptions'
import { handleAppearance } from './routes/appearance'
import {
  archiveBoxOnPath,
  archiveBoxes,
  archiveStatus,
  authorizeArchiveSignIn,
  handleArchives,
  openArchives,
} from './routes/archives'
import { handleBackups, IMPORT_PART, IMPORT_PART_BYTES } from './routes/backups'
import { handleBilling } from './routes/billing'
import { handleBoxBuildRequests } from './routes/box-build-requests'
import { boxesOn, handleBoxes } from './routes/boxes'
import { handleConnectorSettings } from './routes/connector'
import { json, type Route, type RouteContext } from './routes/context'
import { handleCredits } from './routes/credits'
import { handleDesktopDownloads, desktopPath } from './routes/desktop-downloads'
import { handleDevices } from './routes/devices'
import { handleGrants } from './routes/grants'
import { handleHostOrders, type HostOrders } from './routes/host-orders'
import { handleLocalGateways } from './routes/local-gateways'
import { handleMeAccount } from './routes/me-account'
import { handleReef, runnerReef } from './routes/reef-rpc'
import { FRESH_PREFIX, freshSignIn, handleRemovals } from './routes/removals'
import { handleResizes } from './routes/resizes'
import { handleSpend } from './routes/spend'
import { handleStaffAccounts } from './routes/staff-accounts'
import { handleStaffPeople } from './routes/staff-people'
import { handleStepUp } from './routes/step-up'
import { handleSupport } from './routes/support'
import { handleSupportAccess } from './routes/support-access'
import { handleSystems } from './routes/systems'
import { handleTeam } from './routes/team'
import { handleTicketAccess } from './routes/ticket-access'
import { handleTickets } from './routes/tickets'
import { handleRunner, type RunnerEnv } from './runner'
import { cookieKey } from './sealed-cookie'
import {
  openSelfHostedBrowser,
  reportSelfHosted,
  SELF_HOSTED_REPORT,
  localRoutes,
  type SelfHostedEnv,
} from './self-hosted'
import { checkSession, SESSION_PATH } from './session'
import { handleSignOut } from './sign-out'
import {
  archiveAccessOn,
  archiveAccessSession,
  archiveFresh,
  clearSignIn,
  handleSignIn,
  hasSession,
  isSignInPath,
  SIGN_IN,
  sessionOf,
  signInOn,
  type SignInEnv,
} from './signin'
import { STEP_UP_PREFIX, staffRoleOf, stepUpFresh } from './staff'
import {
  configuredDeskOrigin,
  deskOrigin,
  deskSignInLink,
  framedByDesk,
  SUPPORT_DESK_PAGE,
  supportChat,
  withDesk,
  type SupportDeskEnv,
} from './support-desk'
import {
  FILE_DOWNLOAD,
  FILE_FORM_MAX,
  FILE_POLICY,
  FILE_UPLOAD,
  FILE_UPLOAD_HEADER,
  pruneFiles,
  supportFilesConfig,
  type SupportFilesEnv,
} from './support-files'

export { Target2Pair } from './billing/target2-relay'

// The cutover's write freeze (db.ts): try again in a few minutes.
const frozen = (env: { CONSOLE_WRITE_FREEZE?: string }) =>
  env.CONSOLE_WRITE_FREEZE === 'true'

// During the freeze a request that may change something is refused at the
// door, before any outside effect (Keycloak, Stripe, a box): a write route
// would otherwise call Keycloak first and fail only at its database write.
// frozenDb (db.ts) stays the second guard. Only the cutover's own runner
// calls pass: the Postgres jobs and the halt latch, and the browser's error
// reports (errors.ts forwards them to Sentry and keeps nothing).
const FROZEN_OPEN =
  /^\/api\/(runner\/(pg\/(setup|copy|copy-back|restore)|halt|halt\/clear)|errors)$/
function refusedByFreeze(request: Request, url: URL, env: Env): boolean {
  if (!frozen(env)) return false
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return false
  return !FROZEN_OPEN.test(url.pathname)
}

function paused(): Response {
  const res = json({ error: new WritesPaused().message, reason: 'paused' }, 503)
  res.headers.set('retry-after', '300')
  return res
}

export interface Env
  extends
    BoxStatusEnv,
    CheckoutEnv,
    ConnectorEnv,
    CreditsEnv,
    ErrorsEnv,
    KeycloakEnv,
    RunnerEnv,
    RelayBindings,
    SelfHostedEnv,
    SignInEnv,
    SupportDeskEnv,
    SupportFilesEnv {
  ARC_FORGE_HOST?: HostOrders
  ARC_FORGE_INVENTORY?: InventoryBinding
  ARC_FORGE_ACTIVITY?: ActivityBinding
  ARC_FORGE_GRANTS?: GrantPolicy & {
    manages(account: string): Promise<boolean>
  }
  SUPPORT_DRAFT_PORTAL?: string
  SUPPORT_DRAFT_LOCALE?: string
  ASSETS: Fetcher
  CLAWS: KVNamespace
  ACCESS_TEAM_DOMAIN: string
  // The Access app on the staff paths /api/staff/* (tofu/console main.tf).
  ACCESS_AUD: string
  ACCOUNTS_URL?: string
  // The Arc Forge account: its members are staff (tofu/keycloak internal.tf).
  STAFF_ACCOUNT_ID?: string
  REEF_DIAGNOSTICS?: string
  // The aud tag of the staff step-up Access app (tofu/console/step-up.tf),
  // on paths /api/staff/high and /api/high. Unset: no staff big action and
  // no box delete is possible.
  STEP_UP_AUD?: string
  // Plain box exports, written by the gateway's backup runner.
  BOX_EXPORTS?: R2Bucket
  // "on": the Owner's box delete is open (tofu/console box_removals).
  BOX_REMOVALS?: string
  BOX_ARCHIVE_IDS?: string
  // The bigger box sizes on sale, JSON (tofu/console box_resizes).
  BOX_SIZES?: string
}

// Each part of the account model owns one file; this list only joins them.
const routes: Route[] = [
  handleStepUp,
  handleAccounts,
  handleCredits,
  handleSpend,
  handleBilling,
  handleGrants,
  handleAdoptions,
  handleBoxBuildRequests,
  handleStaffAccounts,
  handleStaffPeople,
  handleActivity,
  handleCancelFeedback,
  handleTeam,
  handleBoxes,
  handleSupport,
  handleReef,
  handleSupportAccess,
  handleTickets,
  handleTicketAccess,
  handleBackups,
  handleDesktopDownloads,
  handleDevices,
  handleConnectorSettings,
  handleMeAccount,
  handleHostOrders,
  handleLocalGateways,
  handleAppearance,
  handleAccountName,
  handleRemovals,
  handleArchives,
  handleResizes,
]

const MAX_BODY = 8 * 1024
// The end of an import upload lists up to 160 parts and their etags.
const MAX_IMPORT_DONE_BODY = 32 * 1024
const IMPORT_DONE_PATH =
  /^\/api\/claws\/[bc][0-9a-hjkmnp-tv-z]{5}\/import\/[0-9a-f-]{36}\/done$/

// Every write: from the console's own page, as JSON, small. This stops a
// cross-site form post riding on the sign-in or Access cookie.
function writeRefused(request: Request, env: Env): Response | null {
  if (request.method === 'GET' || request.method === 'HEAD') return null
  if (!['POST', 'PUT', 'DELETE'].includes(request.method))
    return json({ error: 'method not allowed' }, 405)
  const origin = request.headers.get('origin')
  if (!env.CONSOLE_ORIGIN || origin !== env.CONSOLE_ORIGIN)
    return json({ error: 'forbidden' }, 403)
  const type = request.headers.get('content-type') ?? ''
  const length = Number(request.headers.get('content-length') ?? '0')
  const path = new URL(request.url).pathname
  // One part of an import upload (routes/backups.ts): raw bytes, which a
  // cross-site form cannot send without a preflight.
  if (request.method === 'PUT' && IMPORT_PART.test(path)) {
    if (type !== 'application/octet-stream')
      return json({ error: 'unsupported media type' }, 415)
    if (!Number.isFinite(length) || length > IMPORT_PART_BYTES)
      return json({ error: 'too large' }, 413)
    return null
  }
  // One support file (support-files.ts). The header makes a cross-site form
  // send a preflight, as the JSON type does for other writes.
  if (
    env.SUPPORT_FILES === 'true' &&
    request.method === 'POST' &&
    FILE_UPLOAD.test(path)
  ) {
    if (
      !type.startsWith('multipart/form-data;') ||
      request.headers.get(FILE_UPLOAD_HEADER) !== '1'
    )
      return json({ error: 'unsupported media type' }, 415)
    if (!(length > 0 && length <= FILE_FORM_MAX))
      return json({ error: 'too large' }, 413)
    return null
  }
  if (request.method !== 'DELETE' && !type.startsWith('application/json'))
    return json({ error: 'unsupported media type' }, 415)
  // Keep the base64 image and message within the D1 row limit.
  const imageReply =
    request.method === 'POST' &&
    /^\/api\/accounts\/c[a-z0-9]{5}\/tickets(?:\/s[a-z0-9]{9}\/messages)?$/.test(
      path
    )
  const max = imageReply
    ? 2_000_000
    : IMPORT_DONE_PATH.test(path)
      ? MAX_IMPORT_DONE_BODY
      : MAX_BODY
  if (!Number.isFinite(length) || length > max)
    return json({ error: 'too large' }, 413)
  return null
}

export async function handleApi(
  request: Request,
  env: Env,
  deps: {
    inventory?: InventoryServices
    pilot?: ConsolePilot
    verify?: typeof verifyAccess
    directory?: AccountsDirectory | null
    fetcher?: typeof fetch
    // The console sign-in's token calls and keys (signin.ts), for tests.
    signIn?: Parameters<typeof sessionOf>[2]
  } = {}
): Promise<Response> {
  const url = new URL(request.url)
  // Error reports come as a Sentry envelope (plain text), so they skip the
  // JSON write rule; errors.ts checks the origin and the size instead.
  const report = url.pathname === '/api/errors'
  const refused = report ? null : writeRefused(request, env)
  if (refused) return refused

  // Who is asking (platform#1927). The staff paths keep their Access apps:
  // /api/staff/high has the step-up app (a fresh sign-in with a security
  // key, 15 minutes, audience STEP_UP_AUD), every other /api/staff/ path the
  // staff app (ACCESS_AUD). Every other path takes the console's own
  // Keycloak sign-in (signin.ts), so a person with no box takes no Zero
  // Trust seat.
  // Customer deletion needs the customer flow, never the Staff-only app.
  const signIn = signInOn(env)
  const archiveBox = archiveAccessOn(env)
    ? archiveBoxOnPath(url.pathname)
    : undefined
  const staffHigh = url.pathname.startsWith(STEP_UP_PREFIX)
  const staffPath = url.pathname.startsWith('/api/staff/')
  if (!signIn && !archiveBox && url.pathname.startsWith(FRESH_PREFIX))
    return json({ error: 'not found' }, 404)
  const stepUpApp = staffHigh
  if (stepUpApp && !env.STEP_UP_AUD) return json({ error: 'not found' }, 404)
  let identity
  let signInCookie: string | undefined
  if (deps.verify || staffPath || !signIn) {
    try {
      identity = await (deps.verify ?? verifyAccess)(request, {
        teamDomain: env.ACCESS_TEAM_DOMAIN,
        audience: stepUpApp ? (env.STEP_UP_AUD as string) : env.ACCESS_AUD,
      })
    } catch (e) {
      if (e instanceof AccessError)
        return json({ error: 'not signed in', reason: 'access' }, 401)
      throw e
    }
  } else {
    const session = await sessionOf(request, env, {
      fetcher: deps.fetcher,
      ...deps.signIn,
    })
    if (!session.identity) {
      // A failed refresh can also leave us without an identity. Do not
      // silently reuse an older SSO session in that case.
      if (isDesktopVisit(request, url))
        return signInRedirect(url.pathname, true)
      // The sign-out trip is a page visit: go on to the signed-out step.
      const res = SIGN_OUT_TRIP.has(url.pathname)
        ? new Response(null, {
            status: 302,
            headers: {
              location: '/auth/signed-out',
              'cache-control': 'no-store',
            },
          })
        : json({ error: 'not signed in' }, 401)
      return withCookie(res, session.cookie)
    }
    identity = session.identity
    signInCookie = session.cookie
  }
  identity.stepUp = staffHigh && stepUpFresh(identity)
  // An Owner's box delete: a Keycloak sign-in less than 10 minutes old
  // (routes/removals.ts sends the person to a fresh sign-in first).
  identity.fresh = signIn
    ? url.pathname.startsWith(FRESH_PREFIX) && freshSignIn(identity)
    : !!archiveBox &&
      (await archiveFresh(request, env, identity.uid, archiveBox))
  if (report)
    return withCookie(
      await handleErrorReport(request, env, deps.fetcher),
      signInCookie
    )

  // The idle clock (session.ts). The sign-out trip itself (me-account.ts
  // end and done) must pass after an idle answer.
  let sessionCookie: string | undefined
  if (env.KEYCLOAK_CLIENT_SECRET && !SIGN_OUT_TRIP.has(url.pathname)) {
    const check = await checkSession(
      request,
      identity,
      await cookieKey(env.KEYCLOAK_CLIENT_SECRET),
      Date.now(),
      url.pathname === SESSION_PATH && request.headers.get('x-af-use') === '1'
    )
    // A direct browser download has no Console client to handle an idle 401.
    // Require a new login even if the identity provider still has a session.
    if (check.idle && isDesktopVisit(request, url)) {
      if (signIn) return signInRedirect(url.pathname, true)
      return new Response(null, {
        status: 302,
        headers: { location: '/auth/sign-out', 'cache-control': 'no-store' },
      })
    }
    if (check.idle)
      return withCookie(json({ error: 'idle' }, 401), signInCookie)
    sessionCookie = check.cookie
    if (url.pathname === SESSION_PATH && request.method === 'GET')
      return withCookie(
        withCookie(
          json({ leftSeconds: Math.floor(check.leftMs / 1000) }),
          sessionCookie
        ),
        signInCookie
      )
  }
  return withCookie(
    withCookie(
      await routeApi(request, env, url, identity, deps),
      sessionCookie
    ),
    signInCookie
  )
}

const SIGN_OUT_TRIP = new Set(['/api/me/account/end', '/api/me/account/done'])

// The public files and pages (tofu/console checkout_public_paths): no
// sign-in. Every other page of the console needs one.
const PUBLIC_PAGE =
  /^\/(buy(\/|\/status)?|assets\/.*|fonts\/.*|themes\/.*|theme-boot\.js|favicon\.svg|manifest\.webmanifest)$/

// A page visit with no console session goes to the sign-in first, as the
// Access app did, so the page never opens empty. The API answers 401 on its
// own; this only spares the page a round trip.
async function pageGate(
  request: Request,
  url: URL,
  env: Env
): Promise<Response | null> {
  if (!signInOn(env)) return null
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  if (PUBLIC_PAGE.test(url.pathname)) return null
  if (!(request.headers.get('accept') ?? '').includes('text/html')) return null
  if (await hasSession(request, env)) return null
  if (
    url.pathname === SUPPORT_DESK_PAGE &&
    request.headers.get('sec-fetch-dest') === 'iframe' &&
    configuredDeskOrigin(env)
  )
    return deskSignInLink(request.method === 'HEAD')
  return signInRedirect(url.pathname + url.search)
}

function isDesktopVisit(request: Request, url: URL) {
  return (
    request.method === 'GET' &&
    desktopPath.test(url.pathname) &&
    (request.headers.get('accept') ?? '').includes('text/html')
  )
}

function signInRedirect(to: string, fresh = false) {
  const q = new URLSearchParams({ to })
  if (fresh) q.set('fresh', '1')
  const headers = new Headers({
    location: `${SIGN_IN}?${q}`,
    'cache-control': 'no-store',
  })
  // An abandoned fresh login must still look idle on the next visit.
  if (!fresh) headers.append('set-cookie', clearSignIn())
  return new Response(null, { status: 302, headers })
}

function withCookie(res: Response, cookie: string | undefined): Response {
  if (!cookie) return res
  const out = new Response(res.body, res)
  out.headers.append('set-cookie', cookie)
  return out
}

async function routeApi(
  request: Request,
  env: Env,
  url: URL,
  identity: Identity,
  deps: {
    directory?: AccountsDirectory | null
    pilot?: ConsolePilot
    inventory?: InventoryServices
  }
): Promise<Response> {
  const dir = deps.directory === undefined ? directoryFrom(env) : deps.directory
  const data = consoleData(env)
  const ctx: RouteContext = {
    url,
    identity,
    dir,
    data,
    connectorEnabled: Boolean(env.CONNECTOR_ACCESS_AUD),
    selfHosted: localRoutes(env),
    hostOrders: env.ARC_FORGE_HOST,
    claws: env.CLAWS,
    exports: env.BOX_EXPORTS,
    queue: env.PROVISIONING_QUEUE as Queue<unknown> | undefined,
    checkout: env,
    usesVersionedGrants: (account) =>
      deps.pilot
        ? deps.pilot.enabled(account)
        : (env.ARC_FORGE_GRANTS?.manages(account)
            .then((value) => value !== false)
            .catch(() => true) ?? false),
    supportRuntime: env.SUPPORT_RUNTIME,
    supportDraftBox: env.SUPPORT_DRAFT_BOX,
    draftPortal:
      env.SUPPORT_DRAFT_PORTAL && env.SUPPORT_DRAFT_LOCALE
        ? { slug: env.SUPPORT_DRAFT_PORTAL, locale: env.SUPPORT_DRAFT_LOCALE }
        : undefined,
    staffAccount: env.STAFF_ACCOUNT_ID || undefined,
    reefDiagnostics: env.REEF_DIAGNOSTICS === installation.diagnosticsBox,
    removalsOpen: signInOn(env) && env.BOX_REMOVALS === 'on',
    consoleSignIn: signInOn(env),
    resizeSizes: env.BOX_SIZES,
    provisionInChatwoot: Boolean(chatwootProvisionConfig(env)),
    syncStatusInChatwoot: chatwootStatusConfigured(env),
    chatwootClaims: () => chatwootClaimsConfig(env),
    supportFiles: supportFilesConfig(env),
    archiveBoxes: archiveBoxes(
      signInOn(env) || archiveAccessOn(env) ? env.BOX_ARCHIVE_IDS : undefined
    ),
    meAccount:
      env.KEYCLOAK_ISSUER && env.KEYCLOAK_CLIENT_SECRET
        ? { issuer: env.KEYCLOAK_ISSUER, keySource: env.KEYCLOAK_CLIENT_SECRET }
        : undefined,
  }
  try {
    const account = /^\/api\/accounts\/(c[0-9a-hjkmnp-tv-z]{5})\//.exec(
      url.pathname
    )?.[1]
    if (account && account !== ctx.staffAccount && deps.pilot?.enabled(account))
      ctx.grantPolicy = deps.pilot.grantPolicy
    if (
      account &&
      url.pathname === '/api/accounts/' + account + '/primary-agent'
    )
      return await replacePrimary(
        request,
        ctx.claws,
        identity.uid,
        account,
        (await visibleAgents(ctx)).claws
      )
    if (
      !deps.pilot &&
      account &&
      account !== ctx.staffAccount &&
      env.ARC_FORGE_GRANTS &&
      /^\/api\/accounts\/[^/]+\/(team|members|boxes|invites)(\/|$)/.test(
        url.pathname
      )
    ) {
      const managed = await env.ARC_FORGE_GRANTS.manages(account).catch(
        () => null
      )
      if (managed !== false) {
        if (managed !== true || !ctx.data)
          return json({ error: 'access unavailable' }, 503)
        if (
          request.method !== 'GET' &&
          url.pathname.startsWith('/api/accounts/' + account + '/boxes/')
        )
          return json({ error: 'use member access' }, 409)
        ctx.grantPolicy = env.ARC_FORGE_GRANTS
      }
    }
    if (
      !deps.pilot &&
      account &&
      env.ARC_FORGE_ACTIVITY &&
      url.pathname === '/api/accounts/' + account + '/session-activity'
    ) {
      return (
        (await boundActivity(request, ctx, env.ARC_FORGE_ACTIVITY)) ??
        json({ error: 'not found' }, 404)
      )
    }
    if (deps.inventory && !deps.pilot) {
      const inventory = await inventoryRoute(request, ctx, deps.inventory)
      if (inventory) return inventory
    }
    if (!deps.inventory && !deps.pilot && env.ARC_FORGE_INVENTORY) {
      const response = await boundInventory(
        request,
        ctx,
        env.ARC_FORGE_INVENTORY
      )
      if (response) return response
    }
    const systems = await handleSystems(request, ctx, deps.pilot)
    if (systems) return systems
    const response = await consoleRoute(request, ctx, deps.pilot)
    if (response) return response
    for (const route of routes) {
      const res = await route(request, ctx)
      if (res) return res
    }
    if (request.method !== 'GET') return json({ error: 'not found' }, 404)
    return await builtIn(url, env, ctx, deps.pilot, deps.inventory)
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status)
    if (e instanceof WritesPaused) return paused()
    if (e instanceof ConflictError) return json({ error: e.message }, 409)
    if (e instanceof KeycloakError)
      return json(
        { error: e.status === 404 ? 'not found' : 'accounts unavailable' },
        e.status === 404 ? 404 : 502
      )
    throw e
  }
}

// A new box's look is saved on first sight; during the freeze it cannot
// be, so the page shows the boxes without it for those minutes.
async function looks(...args: Parameters<typeof withAppearances>) {
  try {
    return await withAppearances(...args)
  } catch (e) {
    if (e instanceof WritesPaused) return args[1]
    throw e
  }
}

async function visibleAgents(ctx: RouteContext) {
  const { dir, identity } = ctx
  const records = parseClaws(await ctx.claws.get('claws'))
  const on =
    dir && identity.uid ? await boxesOn(dir, identity.uid, records) : []
  const claws = clawsFor(identity.email, records, on)
  if (ctx.data && claws.some((claw) => claw.account)) {
    const archived = await openArchives(ctx.data.system())
    for (const claw of claws) {
      if (!claw.account) continue
      const row = archived.get(claw.name)
      if (row || ctx.archiveBoxes?.has(claw.name))
        claw.archive = row ? archiveStatus(row) : 'available'
    }
  }

  return { claws, records }
}

async function builtIn(
  url: URL,
  env: Env,
  ctx: RouteContext,
  pilot?: ConsolePilot,
  inventory?: InventoryServices
) {
  const { identity, dir } = ctx
  switch (url.pathname) {
    case '/api/me': {
      // Live roles, never from the token.
      const accounts =
        dir && identity.uid ? await dir.accountsOf(identity.uid) : []
      // The buyer claim writes: it waits for the end of the freeze.
      if (identity.uid && !frozen(env))
        await claimAdoptedOrders(
          ctx.data?.system(),
          identity.uid,
          accounts,
          dir
        )
      // Staff = a member of the Arc Forge account, read live like any
      // other account. Its account goes first, so pages that open the
      // first account open Arc Forge's for staff.
      const staff =
        !!ctx.staffAccount && accounts.some((a) => a.id === ctx.staffAccount)
      // The Citadel role (staff.ts): admin, support, or null for a member
      // of the Arc Forge account with no staff role.
      const staffRole =
        staff && dir && ctx.staffAccount
          ? await staffRoleOf(dir, ctx.staffAccount, identity.uid)
          : null
      if (staff)
        accounts.sort(
          (a, b) =>
            Number(b.id === ctx.staffAccount) -
            Number(a.id === ctx.staffAccount)
        )
      // The name the person wrote in Settings, General; the sign-in's name
      // when there is none (25 Nov 2026). Shown as written.
      const kc =
        dir?.nameOf && identity.uid
          ? await dir.nameOf(identity.uid).catch(() => null)
          : null
      const pilotId = pilotAccount(pilot, accounts)
      const choices =
        pilotId && pilot?.sessions?.enabled
          ? await pilot.sessions.choices(identity, pilotId).catch(() => null)
          : null
      const full = kc ? `${kc.first} ${kc.last}`.trim() : ''
      return json({
        email: identity.email,
        name: full || identity.name,
        firstName: kc?.first.trim() || null,
        uid: identity.uid,
        // Whether this sign-in used a second step. Null when the sign-in
        // did not say how it was made.
        secondStep: identity.amr?.length
          ? identity.amr.some((m) => m === 'otp' || m === 'hwk')
          : null,
        accountsUrl: env.ACCOUNTS_URL || null,
        staff,
        staffRole,
        pilotAccount: pilotId,
        payAsYouGo: true,
        arcForgeHost: env.ARC_FORGE_HOST ? true : undefined,
        inventoryAccount: pilot
          ? undefined
          : inventory
            ? inventoryAccount(inventory, ctx, accounts)
            : await boundAccount(env.ARC_FORGE_INVENTORY, ctx, accounts),
        accountFeatures:
          pilotId && (pilot?.preferences || choices)
            ? {
                [pilotId]: {
                  preferences: pilot?.preferences === true,
                  activity: choices ? { agents: choices } : undefined,
                },
              }
            : pilot
              ? undefined
              : await activityFeatures(env.ARC_FORGE_ACTIVITY, ctx, accounts),
        accounts,
        // The support desk's address (staff open tickets there), and the
        // chat widget's settings for a customer (support-desk.ts). Staff
        // get no widget: they answer in the desk.
        supportDesk: configuredDeskOrigin(env),
        supportClaims: ctx.syncStatusInChatwoot ? true : undefined,
        supportChat: staff ? null : await supportChat(env, identity.uid),
      })
    }
    case '/api/me/openclaw-release': {
      try {
        const release = await fetch(
          'https://registry.npmjs.org/openclaw/latest',
          {
            redirect: 'error',
            signal: AbortSignal.timeout(4000),
            cf: { cacheEverything: true, cacheTtl: 3600 },
          }
        )
        if (release.ok) {
          const { version } = await release.json<{ version: string }>()
          if (
            typeof version === 'string' &&
            /^\d{4}\.\d{1,2}\.\d{1,2}$/.test(version)
          )
            return json({ version })
        }
      } catch {
        /* Release availability must not affect agent health. */
      }
      return json({ error: 'Release unavailable' }, 503)
    }
    case '/api/me/claws': {
      const { claws: visible, records } = await visibleAgents(ctx)
      const claws = await withPrimary(ctx.claws, identity.uid, visible)
      // The online light from each box's own status series (box-status.ts).
      // No series: the record's status, which the deploy never writes.
      const live = await boxStatuses(
        env,
        claws.map((c) => c.name)
      )
      return json({
        // System scope on a person's path: the names are already only
        // this person's boxes (clawsFor, boxesOn), and legacy boxes have no
        // account to scope to (data.test.ts lists this file).
        claws: await looks(
          ctx.data?.system(),
          claws.map((c) => {
            const box = live.get(c.name)
            return box ? { ...c, status: box.status, checks: box.checks } : c
          }),
          records,
          ctx.connectorEnabled
        ),
      })
    }
    default:
      return json({ error: 'not found' }, 404)
  }
}

// Every response: our scripts and the exact Stripe origins, no framing of the
// console, no referrer to the
// claws a person opens. Styles allow inline, for the style tags the UI
// library adds.
async function handleConsoleSignIn(request: Request, url: URL, env: Env) {
  if (signInOn(env) || !archiveAccessOn(env) || !isSignInPath(url.pathname))
    return handleSignIn(request, env)
  try {
    const identity = await verifyAccess(request, {
      teamDomain: env.ACCESS_TEAM_DOMAIN,
      audience: env.ACCESS_AUD,
    })
    const session = await archiveAccessSession(request, identity.uid)
    if (!session) return json({ error: 'not signed in', reason: 'access' }, 401)
    if (request.method === 'GET' && url.pathname === SIGN_IN)
      await authorizeArchiveSignIn(
        {
          archiveBoxes: archiveBoxes(env.BOX_ARCHIVE_IDS),
          claws: env.CLAWS,
          data: consoleData(env),
          dir: directoryFrom(env),
          identity,
        },
        url.searchParams.get('archive')
      )
    return handleSignIn(request, env, {}, session)
  } catch (error) {
    if (error instanceof AccessError)
      return json({ error: 'not signed in', reason: 'access' }, 401)
    if (error instanceof HttpError)
      return json({ error: error.message }, error.status)
    throw error
  }
}

const security = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self' https://js.stripe.com https://checkout.stripe.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https://stripe.com https://checkout.stripe.com",
    'frame-src https://js.stripe.com https://hooks.stripe.com https://checkout.stripe.com',
    "connect-src 'self' https://api.stripe.com https://checkout.stripe.com https://js.stripe.com",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
}

const worker = {
  async fetch(
    request: Request,
    env: Env,
    ctx?: ExecutionContext,
    inventory?: InventoryServices
  ): Promise<Response> {
    const url = new URL(request.url)
    let res: Response
    if (url.pathname === gatewayPath || url.pathname === boxPath)
      return connectTrial(request, env)
    try {
      if (
        url.hostname === env.SELF_HOSTED_PUBLIC_HOST ||
        /^[0-9a-f-]{36}-local\./.test(url.hostname)
      )
        return await openSelfHostedBrowser(
          request,
          env,
          consoleData(env),
          directoryFrom(env),
          ctx
        )
      // The runner API has its own Access app and token (runner.ts): it never
      // takes a person's sign-in, and a person's route never takes the token.
      res = refusedByFreeze(request, url, env)
        ? paused()
        : url.pathname === SELF_HOSTED_REPORT ||
            url.pathname.startsWith(SELF_HOSTED_REPORT + '/')
          ? await reportSelfHosted(request, env, consoleData(env))
          : url.pathname === '/webhooks/chatwoot'
            ? await handleChatwootInbound(request, env, () =>
                consoleData(env)?.system()
              )
            : url.pathname.startsWith('/auth/')
              ? ((await handleConsoleSignIn(request, url, env)) ??
                handleSignOut(request, env) ??
                (await env.ASSETS.fetch(request)))
              : url.pathname.startsWith('/api/runner/')
                ? await handleRunner(request, env, {
                    reef:
                      env.REEF_DIAGNOSTICS === installation.diagnosticsBox
                        ? (db) =>
                            runnerReef(
                              request,
                              db,
                              env.CLAWS,
                              directoryFrom(env),
                              env.STAFF_ACCOUNT_ID
                            )
                        : undefined,
                  })
                : url.pathname.startsWith('/api/connector/')
                  ? await handleConnector(request, env)
                  : url.pathname.startsWith('/api/')
                    ? await handleApi(request, env, { inventory })
                    : url.pathname.startsWith('/checkout/') ||
                        url.pathname === '/webhooks/stripe' ||
                        url.pathname === '/webhooks/stripe/payg'
                      ? await handleCheckout(
                          request,
                          env,
                          directoryFrom(env) ?? undefined
                        )
                      : ((await pageGate(request, url, env)) ??
                        (await env.ASSETS.fetch(request)))
    } catch (e) {
      // The cutover's write freeze is not an error: ask to send again later.
      if (e instanceof WritesPaused) res = paused()
      else {
        // An error no route handled: report it (path only), then answer 500.
        const sent = reportWorkerError(e, url.pathname, env)
        if (ctx) ctx.waitUntil(sent)
        else await sent
        res = json({ error: 'internal error' }, 500)
      }
    }
    const out = new Response(res.body, res)
    for (const [k, v] of Object.entries(security)) out.headers.set(k, v)
    const buy =
      url.pathname === '/buy' ||
      url.pathname === '/buy/' ||
      url.pathname === '/buy/status'
    let csp = security['content-security-policy']
    if (buy)
      csp = csp
        .replace(
          "script-src 'self' https://js.stripe.com https://checkout.stripe.com",
          "script-src 'self' https://js.stripe.com https://checkout.stripe.com https://challenges.cloudflare.com"
        )
        .replace('frame-src ', 'frame-src https://challenges.cloudflare.com ')
        .replace(
          'connect-src ',
          'connect-src https://challenges.cloudflare.com '
        )
    const desk = configuredDeskOrigin(env)
    csp = withDesk(csp, deskOrigin(env))
    if (desk && url.pathname === SUPPORT_DESK_PAGE) {
      csp = framedByDesk(csp, desk)
      out.headers.delete('x-frame-options')
    }
    if (
      FILE_DOWNLOAD.test(url.pathname) &&
      res.headers.get('content-security-policy') === FILE_POLICY
    )
      csp = FILE_POLICY
    out.headers.set('content-security-policy', csp)
    if (buy) {
      out.headers.set('cache-control', 'no-store')
    }
    if (
      !url.pathname.startsWith('/assets/') &&
      !url.pathname.startsWith('/fonts/')
    )
      out.headers.set('cache-control', 'no-store')
    return out
  },
  async scheduled(event: ScheduledController, env: Env) {
    // The nightly copy only reads: it runs in the freeze too.
    if (event.cron === BACKUP_CRON) {
      // The schedule exists only with console_pg_backups: a missing
      // binding is an error, never a quiet night without a copy.
      try {
        const backup = pgBackupData(env)
        if (!backup)
          throw new Error(
            'nightly console copy cannot run: a Postgres, bucket or key binding is missing (data.ts pgBackupData)'
          )
        await nightly(backup)
      } catch (e) {
        await reportWorkerError(e, '/cron/pg-backup', env)
        throw e
      }
      return
    }
    // The outbox calls outside services, then writes: not during the freeze.
    const data = consoleData(env)
    if (!data || frozen(env)) return
    if (event.cron === CHATWOOT_INBOUND_CRON) {
      // Also when files are off, so that switching off keeps no details.
      await pruneFiles(data.system()).catch((error) =>
        reportWorkerError(error, '/cron/support-files', env)
      )
      await flushChatwootInbound(env, data.system())
      return
    }
    await flushCheckoutOutbox(env)
  },
} satisfies ExportedHandler<Env>

// Keep rollout decisions out of request fields and environment JSON.
export function consoleWorker(inventory?: InventoryServices) {
  return {
    fetch(request: Request, env: Env, ctx?: ExecutionContext) {
      return worker.fetch(request, env, ctx, inventory)
    },
    scheduled: worker.scheduled,
  } satisfies ExportedHandler<Env>
}
export default consoleWorker()
