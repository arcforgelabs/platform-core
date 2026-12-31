import { useQuery, useQueryClient } from '@tanstack/react-query'
import { fetchApi } from '@/lib/staff-signin'
import { useScope } from './organisation-context'

export type Me = {
  email: string
  name: string
  // The first name from Settings, General, as written; null when none.
  firstName?: string | null
  // The person's Keycloak ID; absent in the demo.
  uid?: string
  pilotAccount?: string
  payAsYouGo?: boolean
  arcForgeHost?: boolean
  inventoryAccount?: string
  inventoryAccounts?: string[]
  localStaging?: boolean
  accountsUrl: string | null
  // This sign-in used a second step. Null or absent: not known.
  secondStep?: boolean | null
  // A member of the Arc Forge account (STAFF_ACCOUNT_ID), read live.
  staff?: boolean
  // The Citadel staff role (worker/staff.ts): admin, support, or null.
  staffRole?: 'admin' | 'support' | null
  // The customer accounts the person is in, with their live role.
  accounts?: { id: string; name: string; role: 'owner' | 'admin' | 'member' }[]
  // The support desk's address, or null when it is off (worker/support-desk.ts).
  supportDesk?: string | null
  supportClaims?: boolean
  // The chat widget's settings for a customer; null for staff or when off.
  supportChat?: {
    url: string
    websiteToken: string
    identifier: string
    identifierHash: string
  } | null
}

export type Claw = {
  primary?: boolean
  archive?:
    | 'available'
    | 'archiving'
    | 'archived'
    | 'unarchiving'
    | 'archive-blocked'
    | 'archive-cancelling'
    | 'archive-cancel-blocked'
    | 'restore-blocked'
  appearance?: {
    syncAvatar?: boolean
    illustration?: string
    avatar?: string
    style: 'lobster' | 'pixel'
    palette: string
    mascot?: string | null
  }
  name: string
  computerId?: string
  label: string
  url: string
  connection?: 'connected' | 'unknown' | 'stale'
  nameUpdate?: { target: string; state: 'pending' | 'failed' }
  // The box's account; none for a legacy box.
  account?: string
  status?: string
  version?: string
  // The latest status checks of the box, oldest first, at most CHECKS_MAX
  // (24 Nov 2026: the card's status line is a timeline of checks).
  checks?: Check[]
}

export type Check = { at: string; state: 'ok' | 'unknown' | 'down' }
export const CHECKS_MAX = 24

// A lost response does not prove that a write failed. Reconcile before retry.
export const WRITE_OUTCOME_UNKNOWN =
  'No clear reply. The action may have completed. Check the current state before trying again.'

export class ApiError extends Error {
  // reason: the Worker's short error word, such as 'idle' (a 401 after 1
  // hour with no use, worker/session.ts).
  constructor(
    public status: number,
    public reason?: string
  ) {
    super(`API error ${status}`)
  }
}

// The error for a failed answer, with the Worker's error text when it sent
// one.
export async function apiErrorOf(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown }
  const text = typeof data.error === 'string' ? data.error : undefined
  const e = new ApiError(res.status, text)
  if (text) e.message = text
  return e
}

// Demo mode (VITE_DEMO=1) shows synthetic data with no Worker. It is for
// local work and screenshots only; a production build never sets it.
export const demo = import.meta.env.VITE_DEMO === '1'

// Everyone who uses the console has an organisation: the demo shows its
// default one (24 Nov 2026).
const demoMe: Me = {
  email: 'jordan@acme.example',
  name: 'jordan',
  accountsUrl: null,
  accounts: [{ id: 'c7k2mq', name: 'Acme', role: 'owner' }],
}

const demoClaws: Claw[] = [
  {
    name: 'acme',
    appearance: { style: 'lobster', palette: 'blue' },
    label: 'Acme assistant',
    url: 'https://acme.arcforge.space/',
    status: 'online',
    version: '2026.10.3',
  },
  {
    name: 'acme-ops',
    appearance: { style: 'lobster', palette: 'clawtoodeetoo' },
    label: 'Acme ops',
    url: 'https://acme-ops.arcforge.space/',
    status: 'online',
    version: '2026.10.3',
  },
]

export async function getJson<T>(path: string): Promise<T> {
  const res = await fetchApi(path, {
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  })
  if (!res.ok) throw await apiErrorOf(res)
  return (await res.json()) as T
}

// A write to the Worker: same origin, JSON (the Worker refuses anything
// else). The Worker's error text is shown as it is.
export async function sendJson<T = unknown>(
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body: unknown = {}
): Promise<T> {
  const res = await fetchApi(path, {
    method,
    credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw await apiErrorOf(res)
  if (res.status === 204 || res.status === 205) return {} as T
  try {
    return (await res.json()) as T
  } catch {
    // A successful status without its result cannot confirm the write.
    throw new Error(WRITE_OUTCOME_UNKNOWN)
  }
}

// One file with its fields. The browser sets the form's own content type.
export async function sendForm<T>(path: string, form: FormData): Promise<T> {
  const res = await fetchApi(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { accept: 'application/json', 'x-arcforge-upload': '1' },
    body: form,
  })
  if (!res.ok) throw await apiErrorOf(res)
  try {
    return (await res.json()) as T
  } catch {
    throw new Error(WRITE_OUTCOME_UNKNOWN)
  }
}

export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: () => (demo ? demoMe : getJson<Me>('/api/me')),
    staleTime: 5 * 60 * 1000,
  })
}

// Demo mode: each agent gets a new check every few seconds, mostly online,
// so the status timeline can be seen filling up and moving left.
function demoCheck(claw: Claw): Claw {
  const r = Math.random()
  const state: Check['state'] = r < 0.75 ? 'ok' : r < 0.92 ? 'unknown' : 'down'
  const checks = [
    ...(claw.checks ?? []),
    { at: new Date().toISOString(), state },
  ].slice(-CHECKS_MAX)
  return {
    ...claw,
    checks,
    status:
      state === 'ok' ? 'online' : state === 'down' ? 'offline' : undefined,
  }
}

export function homeAgent(rows: Claw[] = []) {
  const available = rows.filter((c) => !c.archive || c.archive === 'available')
  return (
    available.find((c) => c.primary) ??
    available.find((c) => c.status === 'online') ??
    available[0]
  )
}

export function useClaws(enabled = true) {
  const { id, multiple, blocked } = useScope()
  const client = useQueryClient()
  return useQuery({
    queryKey: ['claws'],
    enabled,
    // Mutations update the viewer-wide cache. Each observer sees only its organisation.
    select: (rows: Claw[]) =>
      blocked
        ? []
        : rows.filter((c) =>
            c.account ? c.account === id || (!id && !multiple) : !multiple
          ),
    queryFn: async () =>
      demo
        ? (client.getQueryData<Claw[]>(['claws']) ?? demoClaws).map(demoCheck)
        : (await getJson<{ claws: Claw[] }>('/api/me/claws')).claws,
    refetchInterval: (query) =>
      demo
        ? 3000
        : query.state.data?.some(
              ({ archive }) =>
                archive === 'archiving' ||
                archive === 'unarchiving' ||
                archive === 'archive-cancelling'
            )
          ? 5000
          : query.state.data?.some(
                (claw) => claw.nameUpdate?.state === 'pending'
              )
            ? 5000
            : query.state.data?.some((claw) => claw.account)
              ? 60000
              : false,
  })
}

// Ends the Arc Forge sign-in and the Access session (worker/sign-out.ts).
export const signOutUrl = '/auth/sign-out'

export function initialsOf(me: Me | undefined) {
  return (me?.name ?? '?').slice(0, 2).toUpperCase()
}
