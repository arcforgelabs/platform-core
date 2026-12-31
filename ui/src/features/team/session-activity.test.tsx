import { renderRoute } from '@/test/render-route'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())
const account = { id: 'c00001', name: 'Test organisation', role: 'member' }
const me = {
  name: 'Test member',
  email: 'member@example.test',
  accountsUrl: null,
  uid: 'm1',
  accounts: [account],
  accountFeatures: {
    c00001: {
      activity: { agents: [{ id: 'a2', name: 'Writer' }] },
      preferences: true,
    },
  },
}

it('uses scoped session history and removes prior rows when permission ends', async () => {
  const paths: string[] = []
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/me') return Response.json(me)
    if (path.endsWith('/team'))
      return Response.json({
        account,
        me: me.uid,
        role: 'member',
        boxes: [],
        members: [],
      })
    if (!path.includes('session-activity')) throw Error('Unexpected request')
    paths.push(path)
    if (path.includes('current=1'))
      return Response.json({ error: 'not found' }, { status: 404 })
    return Response.json({
      sessions: [
        {
          sessionId: 's1',
          actor: 'automation',
          agentId: 'a2',
          status: 'completed',
          memberId: null,
          lastActivity: 1,
        },
      ],
      counts: {},
      present: [],
      total: 1,
      observedAt: 1,
      nextCursor: null,
    })
  })
  const s = await renderRoute('/activity', {
    me,
    claws: [],
  })
  await expect.element(s.getByText('completed', { exact: true })).toBeVisible()
  await s.getByRole('combobox', { name: 'Sessions' }).click()
  await s.getByRole('option', { name: 'Automation' }).click()
  await expect
    .poll(() => paths.some((p) => p.includes('actor=automation')))
    .toBe(true)
  await s.getByRole('combobox', { name: 'Sessions' }).click()
  await s.getByRole('option', { name: 'Writer' }).click()
  await expect.poll(() => paths.some((p) => p.includes('agent=a2'))).toBe(true)
  await s.getByRole('combobox', { name: 'Sessions' }).click()
  await s.getByRole('option', { name: 'Current work' }).click()
  await expect.poll(() => paths.some((p) => p.includes('current=1'))).toBe(true)
  await expect
    .element(s.getByText('completed', { exact: true }))
    .not.toBeInTheDocument()
})
it('sends only the selected preference and the observed revision', async () => {
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (_path: string, init?: RequestInit) => {
    if (init?.method === 'PUT') writes.push(JSON.parse(String(init.body)))
    return Response.json({
      preferences: [
        {
          accountId: account.id,
          recipientId: me.uid,
          category: 'support.reply',
          channel: 'email',
          enabled: writes.length > 0,
          preferenceRevision: 'p1',
        },
      ],
    })
  })
  const s = await renderRoute('/settings/notifications', {
    me,
    'me-account': {
      profile: { email: me.email, firstName: 'Test', lastName: 'Member' },
      methods: [],
      linked: [],
      sessions: [],
    },
  })
  await s.getByRole('switch', { name: /Support replies/ }).click()
  await expect
    .poll(() => writes)
    .toEqual([
      {
        category: 'support.reply',
        channel: 'email',
        enabled: true,
        preferenceRevision: 'p1',
      },
    ])
})
