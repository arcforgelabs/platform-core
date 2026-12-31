// What every account route gets. index.ts builds it once per request; each
// part of the account model keeps its routes in its own file.
import type { Identity } from '../access'
import type { UsageReader } from '../billing/contract-usage'
import type { chatwootClaimsConfig } from '../chatwoot-claims'
import type { CheckoutEnv } from '../checkout'
import type { ConsoleData } from '../db'
import type { AccountsDirectory } from '../keycloak'
import type { GrantPolicy } from '../pg/member-grants'
import type { Pilot } from '../self-hosted'
import type { SupportFiles } from '../support-files'

export type RouteContext = {
  url: URL
  identity: Identity
  grantPolicy?: GrantPolicy
  // Null until the Keycloak bindings exist: routes then answer 404.
  dir: AccountsDirectory | null
  // The console database (data.ts). Ask it for forAccount(id) once the
  // person is authorised for that account, or system() on staff routes.
  data?: ConsoleData
  sharedUsage?: UsageReader
  connectorEnabled?: boolean
  hostOrders?: import('./host-orders').HostOrders
  selfHosted?: Pilot[]
  // The box list (KV key "claws", written by tofu/console).
  claws: KVNamespace
  // Plain box exports (routes/backups.ts), written by the gateway's backup
  // runner. Absent: export downloads answer 404.
  exports?: R2Bucket
  // Hints for the gateway jobs (box.users, box.build, box.destroy, box.resize).
  queue?: Queue<unknown>
  // Stripe and order bindings, for the order routes (Part 1).
  checkout?: CheckoutEnv
  // The Arc Forge account ID (tofu/keycloak output internal_account_id).
  // Its members are staff; the staff roster owns its member list.
  usesVersionedGrants?: (account: string) => boolean | Promise<boolean>
  draftPortal?: { slug: string; locale: string }
  supportDraftBox?: string
  supportRuntime?: import('./support-draft').SupportRuntime
  staffAccount?: string
  reefDiagnostics?: boolean
  // The Owner's box delete is open (tofu/console box_removals). Unset: the
  // delete routes answer 404 (routes/removals.ts).
  removalsOpen?: boolean
  archiveBoxes?: ReadonlySet<string>
  // The console signs people in itself (signin.ts, platform#1927). Unset:
  // Cloudflare Access in front of every path, as before.
  consoleSignIn?: boolean
  // The bigger box sizes on sale (tofu/console box_resizes, JSON). Unset or
  // empty: the resize routes answer 404 (routes/resizes.ts).
  resizeSizes?: string
  provisionInChatwoot?: boolean
  syncStatusInChatwoot?: boolean
  chatwootClaims?: () => ReturnType<typeof chatwootClaimsConfig>
  // PDF and text files on replies. Unset: the file routes answer 404.
  supportFiles?: SupportFiles
  // The person's own account pages (routes/me-account.ts): the public
  // issuer of the arcforge realm, and the Worker secret its cookie key is
  // derived from. Absent: those routes answer 404.
  meAccount?: { issuer: string; keySource: string }
}

// A route answers with a Response, or null when the path is not its own.
export type Route = (
  request: Request,
  ctx: RouteContext
) => Promise<Response | null>

const headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers })
}
