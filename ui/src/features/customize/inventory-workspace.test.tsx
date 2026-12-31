import { renderRoute } from '@/test/render-route'
import { afterEach, expect, it, vi } from 'vitest'

const accountId = 'c7k2mq'
const host = { computerId: 'harbour-01', gatewayId: 'gw-1', generation: 1 }
function agent(id: string, more = {}) {
  return {
    ...host,
    agentId: id,
    upstreamAgentId: id,
    label: id,
    canOpen: true,
    ...more,
  }
}
const agents = [
  agent('barnacle'),
  agent('puddle'),
  agent('zephyr', {
    label: 'puddle',
    computerId: 'summit-02',
    gatewayId: 'gw-2',
  }),
]
const plugin = {
  id: 'calendar-sync',
  bundled: false,
  enabled: true,
  status: 'loaded',
  restartRequired: null,
}
const skill = (id: string) => ({
  id,
  origin: 'workspace',
  eligible: true,
  missingRequirements: 0,
})
type Lists = Record<'plugins' | 'skills', unknown[] | null>
const calls: { path: string; method: string }[] = []

function serve(
  lists: (agentId: string) => Lists | null,
  {
    stale = false,
    customize = true,
    expiresIn = 600000,
    inventoryOnly = false,
  } = {}
) {
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'https://console.example')
    calls.push({ path: url.pathname, method: init?.method ?? 'GET' })
    const base = {
      accountId,
      actorId: 'user',
      grantRevision: 'r1',
      expiresAt: Date.now() + expiresIn,
    }
    if (url.pathname === `/api/accounts/${accountId}/agents`) {
      if (inventoryOnly && url.searchParams.get('view') !== 'customize')
        return Response.json({}, { status: 404 })
      return Response.json({
        ...base,
        agents: inventoryOnly
          ? agents.map((a) => ({
              ...a,
              canOpen: false,
              canInspect: a.agentId === 'puddle',
            }))
          : agents,
        machines: [],
        customize,
      })
    }
    if (url.pathname !== `/api/accounts/${accountId}/customize`)
      return Response.json({}, { status: 404 })
    const q = url.searchParams
    const data = lists(q.get('agentId')!)
    if (!data) return Response.json({ code: 'not_found' }, { status: 404 })
    const report = (items: unknown[] | null) =>
      items && {
        revision: 'r',
        observedAt: Date.now() - (stale ? 600000 : 1000),
        stale,
        data: items,
      }
    return Response.json({
      ...base,
      ok: true,
      target: {
        scope: 'agent',
        computerId: q.get('computerId'),
        gatewayId: q.get('gatewayId'),
        generation: Number(q.get('generation')),
        agentId: q.get('agentId'),
        upstreamAgentId: q.get('upstreamAgentId'),
      },
      plugins: report(data.plugins),
      skills: report(data.skills),
      profile: null,
      canDraftName: false,
      canPublish: false,
      canManagePlugins: false,
      canManageSkills: false,
    })
  })
}
const open = (path: string, inventoryOnly = false) =>
  renderRoute(path, {
    claws: [],
    me: {
      uid: 'user',
      email: 'member@example.test',
      ...(inventoryOnly
        ? { inventoryAccount: accountId }
        : { pilotAccount: accountId }),
      accounts: [{ id: accountId, role: 'member', name: 'Acme' }],
    },
  })

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  calls.length = 0
})

it('names the agents that share a plugin and offers no changes', async () => {
  serve(() => ({ plugins: [plugin], skills: [] }))
  const s = await open('/customize?agent=barnacle')
  const main = s.getByRole('main')
  await expect.element(main.getByText('calendar-sync')).toBeVisible()
  await expect
    .element(main.getByText('Added to this computer · Running'))
    .toBeVisible()
  await expect.element(main.getByText(/Shared with puddle/)).toBeVisible()
  await expect.element(main.getByText(/Last reported/)).not.toBeInTheDocument()
  expect(main.element().textContent).not.toContain('summit-02')
  expect(main.element().textContent).not.toContain('Out of date')
  expect(
    s.getByRole('button', { name: /install|remove|enable|publish/i }).query()
  ).toBeNull()
  expect(s.getByRole('switch').query()).toBeNull()
  expect(calls.every((c) => c.method === 'GET')).toBe(true)
  expect(calls.some((c) => c.path.startsWith('/api/preview/'))).toBe(false)
})

it('replaces skills when the selected agent changes', async () => {
  serve((id) => ({ plugins: [plugin], skills: [skill(id + '-notes')] }))
  const s = await open('/customize?section=skills&agent=barnacle')
  const main = s.getByRole('main')
  await expect.element(main.getByText('barnacle-notes')).toBeVisible()
  await s.router.navigate({
    to: '/customize',
    search: { section: 'skills', agent: 'puddle' },
  })
  await expect.element(main.getByText('puddle-notes')).toBeVisible()
  await expect.element(main.getByText('barnacle-notes')).not.toBeInTheDocument()
})

it('names the computer when two agents have the same name', async () => {
  serve((id) => ({ plugins: [], skills: [skill(id + '-notes')] }))
  const s = await open('/customize?section=skills&agent=puddle')
  const main = s.getByRole('main')
  await expect.element(main.getByText('puddle-notes')).toBeVisible()
  await main.getByRole('button', { name: /Agent menu/ }).click()
  await expect
    .element(s.getByRole('menuitem', { name: 'puddle harbour-01' }))
    .toBeVisible()
  await s.getByRole('menuitem', { name: 'puddle summit-02' }).click()
  await expect.element(main.getByText('zephyr-notes')).toBeVisible()
  await expect.element(main.getByText('puddle-notes')).not.toBeInTheDocument()
  await expect
    .element(
      main.getByRole('button', { name: 'Agent menu, puddle · summit-02' })
    )
    .toBeVisible()
})

it('tells an unavailable list from an empty one', async () => {
  serve(() => ({ plugins: null, skills: [] }))
  const s = await open('/customize?agent=barnacle')
  const main = s.getByRole('main')
  await expect.element(main.getByText(/Plugin list unavailable/)).toBeVisible()
  await expect
    .element(main.getByText('No plugins installed.'))
    .not.toBeInTheDocument()
  await s.router.navigate({
    to: '/customize',
    search: { section: 'skills', agent: 'barnacle' },
  })
  await expect
    .element(main.getByText('No skills available to barnacle.'))
    .toBeVisible()
})

it('marks an old report as out of date', async () => {
  serve(() => ({ plugins: [], skills: [] }), { stale: true })
  const s = await open('/customize?agent=barnacle')
  await expect.element(s.getByText(/Out of date/)).toBeVisible()
  await expect
    .element(s.getByText('No plugins in the last report.'))
    .toBeVisible()
})

it('never substitutes another agent for one the person cannot see', async () => {
  serve(() => ({ plugins: [plugin], skills: [] }))
  const s = await open('/customize?agent=hidden')
  await expect
    .element(s.getByText('That agent is unavailable. Choose another agent.'))
    .toBeVisible()
  expect(calls.some((c) => c.path.endsWith('/customize'))).toBe(false)
})

it('shows nothing when the server refuses the agent or the grant ends', async () => {
  serve(() => null)
  const refused = await open('/customize?agent=barnacle')
  await expect
    .element(refused.getByText(/plugins and skills are unavailable/))
    .toBeVisible()
  await refused.unmount()
  serve(() => ({ plugins: [plugin], skills: [] }), { expiresIn: 2500 })
  const s = await open('/customize?agent=barnacle')
  const item = s.getByRole('main').getByText('calendar-sync')
  await expect.element(item).toBeVisible()
  serve(() => null)
  await expect.element(item, { timeout: 5000 }).not.toBeInTheDocument()
})

it('stays off when the account has no Customize service', async () => {
  serve(() => ({ plugins: [plugin], skills: [] }), { customize: false })
  const s = await open('/customize')
  await expect
    .element(
      s.getByText('Agent customization is unavailable for this account.')
    )
    .toBeVisible()
  expect(calls.some((c) => c.path.endsWith('/customize'))).toBe(false)
})

it('lets an inventory-only member inspect a permitted agent without a gateway link', async () => {
  serve(() => ({ plugins: [plugin], skills: [] }), { inventoryOnly: true })
  const s = await open('/customize', true)
  await expect
    .element(s.getByRole('main').getByText('calendar-sync'))
    .toBeVisible()
  expect(
    calls
      .filter((c) => c.path.endsWith('/agents'))
      .every((c) => c.method === 'GET')
  ).toBe(true)
  expect(calls.some((c) => c.path.endsWith('/resolve'))).toBe(false)
})

it('opens reported plugin and skill details without granting any write access', async () => {
  serve(() => ({ plugins: [plugin], skills: [skill('notes')] }), {
    inventoryOnly: true,
  })
  const s = await open('/customize', true)
  const main = s.getByRole('main')
  await main.getByText('calendar-sync').click()
  const dialog = s.getByRole('dialog')
  await expect.element(dialog.getByText('Restart required')).toBeVisible()
  await expect.element(dialog.getByText('Unknown')).toBeVisible()
  await s.router.navigate({
    to: '/customize',
    search: { agent: 'puddle', section: 'skills' },
  })
  await main.getByText('notes').click()
  await expect.element(dialog.getByText('Available to puddle')).toBeVisible()
  await expect.element(dialog.getByText('Missing requirements')).toBeVisible()
  expect(calls.every((c) => c.method === 'GET')).toBe(true)
})
