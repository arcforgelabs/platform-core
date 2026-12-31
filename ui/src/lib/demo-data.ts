import type { Billing, ClawBackups, Team, Usage } from './console-api'

// Synthetic data for demo mode (VITE_DEMO=1). Names, hosts and amounts are
// made up. Prices are placeholders until the price list is set.

export const demoTeam: Team = {
  claws: [
    { name: 'acme', label: 'Acme assistant' },
    { name: 'acme-ops', label: 'Acme ops' },
  ],
  seatsIncluded: 10,
  signinRule: 'none',
  members: [
    {
      email: 'jordan@acme.example',
      name: 'Jordan Lee',
      role: 'owner',
      claws: ['acme', 'acme-ops'],
      lastSignIn: '2026-10-26T09:00:00Z',
    },
    {
      email: 'priya@acme.example',
      name: 'Priya Nair',
      role: 'admin',
      claws: ['acme', 'acme-ops'],
      lastSignIn: '2026-10-25T08:10:00Z',
    },
    {
      email: 'sam@acme.example',
      name: 'Sam Ortiz',
      role: 'member',
      claws: ['acme'],
      lastSignIn: '2026-10-26T07:02:00Z',
    },
    {
      email: 'alex@acme.example',
      name: 'Alex Chen',
      role: 'member',
      claws: ['acme'],
      invited: true,
    },
  ],
}

const daily = [
  0.9, 1.4, 0.7, 2.1, 1.3, 1.0, 2.6, 1.7, 1.2, 2.3, 1.4, 2.0, 3.9, 1.6, 1.1,
  1.8, 1.5, 1.2, 2.2, 1.9, 0.8, 1.3, 1.6, 2.4, 1.7, 1.1,
]

export const demoUsage: Usage = {
  currency: 'AUD',
  periodStart: '2026-10-01',
  periodEnd: '2026-10-31',
  included: { used: 42.1, limit: 100 },
  ownSubscription: { connected: true, claws: ['Acme ops'] },
  daily: daily.map((cost, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, '0')}`,
    cost,
  })),
  byPerson: [
    { key: 'Sam Ortiz', requests: 412, tokens: 1_900_000, cost: 18.4 },
    { key: 'Jordan Lee', requests: 266, tokens: 1_200_000, cost: 12.2 },
    { key: 'Priya Nair', requests: 198, tokens: 900_000, cost: 11.5 },
  ],
  byClaw: [
    { key: 'Acme assistant', requests: 701, tokens: 3_300_000, cost: 33.9 },
    { key: 'Acme ops', requests: 175, tokens: 700_000, cost: 8.2 },
  ],
  byModel: [
    { key: 'Claude Sonnet', requests: 540, tokens: 2_600_000, cost: 29.6 },
    { key: 'Claude Haiku', requests: 336, tokens: 1_400_000, cost: 12.5 },
  ],
}

export const demoBilling: Billing = {
  plan: 'Business',
  email: 'billing@acme.example',
  card: 'Visa ••••4242',
  renews: '2026-12-01',
  items: [
    {
      name: 'Agents',
      detail: '2 agents, own boxes, daily backups',
      kind: 'included',
    },
    {
      name: 'Model use',
      detail: 'A$100 a month included, then metered',
      kind: 'included',
    },
    {
      name: 'Care plan · Field',
      detail: 'Fixes, updates, support requests',
      kind: 'addon',
    },
  ],
  invoices: [
    {
      id: 'in_demo_2',
      date: '2026-10-01',
      items: 'Business, Care · Field, metered use',
    },
    { id: 'in_demo_1', date: '2026-09-01', items: 'Business, Care · Field' },
  ],
}

// Six-hourly points ending a few hours ago, newest first.
function demoPoints(prefix: string, count: number) {
  const last = Date.now() - 2 * 3600_000
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i}`,
    at: new Date(last - i * 6 * 3600_000).toISOString(),
    kind: 'scheduled' as const,
  }))
}

export const demoBackups: ClawBackups[] = [
  {
    claw: 'acme',
    label: 'Acme assistant',
    state: 'on',
    every: '6 h',
    keeps: '30 days',
    points: demoPoints('acme', 8),
    importAvailable: true,
  },
  {
    claw: 'acme-ops',
    label: 'Acme ops',
    state: 'off',
    every: '6 h',
    keeps: '2 days',
    points: [],
    importAvailable: true,
  },
]
