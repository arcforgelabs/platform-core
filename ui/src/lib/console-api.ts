import { useQuery } from '@tanstack/react-query'
import { ApiError, demo, getJson, useClaws, type Claw, type Me } from './api'
import { demoBackups, demoBilling, demoTeam, demoUsage } from './demo-data'
import { useScope } from './organisation-context'

// Types for the console pages after Claws. The Worker routes for these come
// later (seats: Keycloak organisations; usage: ClawRouter; billing:
// Stripe). Until a route exists it returns 404,
// and the page says it is not connected yet.

export type Role = 'owner' | 'admin' | 'member'

// The account's sign-in rule, which the Owner picks and Keycloak enforces
// for every member (ui/worker/keycloak.ts).
export type SigninRule = 'none' | 'second-step' | 'security-key'

export type TeamMember = {
  // Null for an open invite. The demo has no IDs.
  uid?: string | null
  inviteId?: string
  // Empty when a User looks: a User sees names and roles only.
  email: string
  name: string
  role: Role
  claws: string[]
  // The agents this person is hidden from and blocked on (no-access list).
  // Owners and Admins see it; empty for a User's view and in the demo.
  blocked?: string[]
  lastSignIn?: string
  invited?: boolean
}

export type Team = {
  // The account this list is for, and the viewer's live role in it.
  account?: {
    id: string
    name: string
    role: Role
    staffRoster?: boolean
    versionedGrants?: boolean
  }
  // The viewer's own person ID, so the page offers no block on themselves.
  me?: string
  // Every account the viewer is in, for the account picker.
  accounts?: { id: string; name: string }[]
  claws: { name: string; label: string }[]
  members: TeamMember[]
  // Null until billing gives a seat count.
  seatsIncluded: number | null
  signinRule?: SigninRule
}

// What GET /api/accounts/:id/team returns (ui/worker/routes/team.ts).
type TeamWire = {
  versionedGrants?: boolean
  staffRoster?: boolean
  role: Role
  members: {
    uid: string | null
    inviteId?: string
    email?: string
    name: string
    role: Role
    boxes?: string[]
    blockedFrom?: string[]
    invited?: boolean
  }[]
  boxes: { id: string; label: string }[]
  seatsIncluded: number | null
  signinRule?: SigninRule
}

// The account in the Team page's ?account=, else the first account on
// /api/me (staff: Arc Forge's). No account: the page says "not connected".
async function liveTeam(pick?: string): Promise<Team> {
  const me = await getJson<Me>('/api/me')
  const accounts = me.accounts ?? []
  const account = pick ? accounts.find((a) => a.id === pick) : accounts[0]
  if (!account) throw new ApiError(404)
  const wire = await getJson<TeamWire>(`/api/accounts/${account.id}/team`)
  return {
    account: {
      ...account,
      role: wire.role,
      staffRoster: wire.staffRoster,
      versionedGrants: wire.versionedGrants,
    },
    me: me.uid ?? undefined,
    accounts: accounts.map(({ id, name }) => ({ id, name })),
    claws: wire.boxes.map((b) => ({ name: b.id, label: b.label })),
    seatsIncluded: wire.seatsIncluded,
    signinRule: wire.signinRule,
    members: wire.members.map((m) => ({
      uid: m.uid,
      inviteId: m.inviteId,
      email: m.email ?? '',
      name: m.name,
      role: m.role,
      claws: m.boxes ?? [],
      blocked: m.blockedFrom ?? [],
      invited: m.invited,
    })),
  }
}

export type UsageRow = {
  key: string
  requests: number
  tokens: number
  cost: number
}

export type Usage = {
  currency: string
  periodStart: string
  periodEnd: string
  included: { used: number; limit: number }
  ownSubscription: { connected: boolean; claws: string[] }
  daily: { date: string; cost: number }[]
  byPerson: UsageRow[]
  byClaw: UsageRow[]
  byModel: UsageRow[]
}

export type Billing = {
  plan: string
  renews: string
  items: { name: string; detail: string; kind: 'included' | 'addon' }[]
  invoices: { id: string; date: string; items: string }[]
  // The billing email and card on the Stripe customer, when known.
  email?: string
  card?: string
}

// Backups of each claw. Arc Forge holds the encryption key,
// so the customer only turns backups on or off, restores, deletes or
// downloads. Every plan has backups; the plan sets how long they are kept.
export type BackupPoint = {
  id: string
  at: string
  kind: 'scheduled' | 'manual' | 'before-restore'
}

export type ClawBackups = {
  claw: string
  label: string
  state: 'on' | 'off' | 'unknown'
  every: string
  keeps: string
  points: BackupPoint[]
  importAvailable?: boolean
  // A job the gateway has not finished yet: one at a time per claw.
  job?: { kind: BackupJob; state: 'uploading' | 'queued' | 'running' }
  restore?: { state: 'running' | 'done' | 'failed'; point: string; at: string }
  // The latest export; a done one downloads for one day.
  export?: {
    id: string
    state: 'queued' | 'running' | 'done' | 'failed' | 'expired'
    at: string
  }
  // The latest Update OpenClaw job.
  update?: { state: 'queued' | 'running' | 'done' | 'failed'; at: string }
  // The latest import of a stock archive into this claw (its agent is
  // replaced). report: counts and names only, when the job has ended.
  import?: {
    id: string
    state: 'uploading' | 'queued' | 'running' | 'done' | 'failed'
    at: string
    report?: ImportReport
  }
}

export type ImportReport = {
  result?: 'ok' | 'failed'
  reason?: string
  imported?: string
  plugins?: string[]
  channels?: string[]
  state_files?: number
}

export type BackupJob =
  'on' | 'off' | 'now' | 'restore' | 'delete' | 'export' | 'update' | 'import'

function demoOr<T>(data: T, path: string) {
  return () => (demo ? Promise.resolve(data) : getJson<T>(path))
}

// The Team page's query key: ['team'] for the first account, or
// ['team', id] for the account picked in ?account=.
export const teamKey = (account?: string) =>
  account ? ['team', account] : ['team']

// The account picked on the Team page now, from the address bar.
export function pickedAccount(): string | undefined {
  return new URLSearchParams(window.location.search).get('account') ?? undefined
}

export const useTeam = (account?: string) =>
  useQuery({
    queryKey: teamKey(account),
    queryFn: () => (demo ? Promise.resolve(demoTeam) : liveTeam(account)),
  })

// Legacy endpoints have no account identifier. Never reuse their cached
// totals in a multi-organisation workspace.
export function useUsage() {
  const { multiple, blocked } = useScope()
  return useQuery({
    enabled: !multiple && !blocked,
    queryKey: ['usage'],
    queryFn: demoOr(demoUsage, '/api/usage'),
  })
}
export function useBilling(enabled = true) {
  const { multiple, blocked } = useScope()
  return useQuery({
    enabled: enabled && !multiple && !blocked,
    queryKey: ['billing'],
    queryFn: demoOr(demoBilling, '/api/billing'),
  })
}
export function useBackups() {
  const { multiple, blocked } = useScope()
  const agents = useClaws(multiple && !blocked)
  return useQuery<ClawBackups[]>({
    select: (rows) => {
      if (blocked) return []
      if (!multiple) return rows
      const ids = new Set(agents.data?.map((c) => c.name))
      return rows.filter((b) => ids.has(b.claw))
    },
    queryKey: ['backups'],
    queryFn: async () => {
      const rows = await demoOr(demoBackups, '/api/backups')()
      if (!Array.isArray(rows)) throw new Error('Could not load backups.')
      return rows
    },
    // While a job runs on a claw, look again every 15 seconds.
    refetchInterval: (q) =>
      !demo &&
      q.state.data?.some(
        (b) =>
          b.job || b.update?.state === 'running' || b.update?.state === 'queued'
      )
        ? 15_000
        : demo
          ? false
          : 60_000,
  })
}
// A box's delete ask (worker/routes/removals.ts). The query fails (404)
// while the delete is closed, and then the card menu shows no Delete box.
export type BoxRemoval = {
  state: 'requested' | 'removing' | 'removed' | 'halted'
  stage: number
  requested_at: number
}
export const useBoxRemoval = (box: string, enabled: boolean) =>
  useQuery<BoxRemoval | null>({
    queryKey: ['removal', box],
    enabled,
    retry: false,
    queryFn: async () =>
      demo
        ? null
        : (
            await getJson<{ removal: BoxRemoval | null }>(
              `/api/claws/${encodeURIComponent(box)}/removal`
            )
          ).removal,
  })

// A box's size and the bigger sizes on sale (worker/routes/resizes.ts).
// Null: no size is on sale (the route answers 404), so the menu has no
// Resize box.
export type BoxSize = { sku: string; label: string; price_aud_month: number }
export type BoxResizes = {
  sku: string | null
  sizes: BoxSize[]
  resize: {
    to_sku: string
    state: 'requested' | 'resizing' | 'resized' | 'halted'
    stage: number
    requested_at: number
  } | null
}
export const useBoxResizes = (box: string, enabled: boolean) =>
  useQuery<BoxResizes | null>({
    queryKey: ['resize', box],
    enabled,
    retry: false,
    queryFn: async () => {
      if (demo) return null
      try {
        return await getJson<BoxResizes>(
          `/api/claws/${encodeURIComponent(box)}/resize`
        )
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null
        throw e
      }
    },
  })

// The Stripe customer portal of one paid box (worker/routes/billing.ts): the
// card, the invoices and a cancel with a reason step. With more than one
// paid box the Worker answers with the boxes to pick from.
export type PortalBox = { order_id: string; sku: string; name: string | null }
export async function openBillingPortal(
  orderId?: string
): Promise<{ url: string } | { boxes: PortalBox[] }> {
  const me = await getJson<Me>('/api/me')
  const account = me.accounts?.[0]
  if (!account) throw new ApiError(404)
  const res = await fetch(`/api/accounts/${account.id}/billing/portal`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(orderId ? { order_id: orderId } : {}),
  })
  const data = (await res.json().catch(() => ({}))) as {
    url?: string
    boxes?: PortalBox[]
    error?: string
  }
  if (res.status === 409 && data.boxes) return { boxes: data.boxes }
  if (!res.ok || !data.url) {
    const e = new ApiError(res.status)
    if (data.error) e.message = data.error
    throw e
  }
  return { url: data.url }
}

export function isUpdating(backup?: ClawBackups) {
  return (
    backup?.job?.kind === 'update' ||
    backup?.update?.state === 'queued' ||
    backup?.update?.state === 'running'
  )
}
export function useAgentStatuses(claws: Claw[] | undefined) {
  const { data } = useBackups()
  const updating = new Set(data?.filter(isUpdating).map((b) => b.claw))
  return claws?.map((c) =>
    updating.has(c.name) ? { ...c, status: 'updating' } : c
  )
}
