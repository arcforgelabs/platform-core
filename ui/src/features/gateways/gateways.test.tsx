import '@/styles/index.css'
import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { AgentPicker } from './agent-picker'
import { CreateAgent } from './create-agent'
import { Systems } from './systems'

const host = { computerId: 'Orbit', gatewayId: 'gw', generation: 2 }
const identity = { actorId: 'user', accountId: 'org', grantRevision: 'g1' }
const agents = ['main', 'writer'].map((id, i) => ({
  ...host,
  agentId: String(i),
  upstreamAgentId: id,
  label: 'Editor',
  canOpen: true,
}))
it('requests only the selected sibling and forgets revoked selections', async () => {
  const resolve = vi.fn(async () => {
    throw new Error('revoked')
  })
  const data = { ...identity, agents, resolve, create: vi.fn() }
  const screen = await render(<AgentPicker data={data} />)
  const select = screen.getByRole('combobox')
  await select.selectOptions(screen.getByRole('option', { name: /writer/ }))
  await screen.getByRole('button', { name: 'Copy link' }).click()
  expect(resolve).toHaveBeenCalledWith(
    { ...host, scope: 'agent', agentId: '1', upstreamAgentId: 'writer' },
    expect.any(AbortSignal)
  )
  await screen.rerender(
    <AgentPicker data={{ ...data, agents: [], grantRevision: 'g2' }} />
  )
  await expect
    .element(screen.getByText('No agents are available to you.'))
    .toBeVisible()
  expect(
    localStorage.getItem(JSON.stringify(['recent-agent', 'org', 'user']))
  ).toBeNull()
})
it('quotes a dedicated host by default and accepts the displayed revision', async () => {
  const quote = vi.fn(async () => ({
    orderId: 'order',
    quoteRevision: 'r2',
    amountMinor: 0,
    recurringMinor: 2500,
    currency: 'AUD',
    usageTerms: 'Per month plus usage',
    validUntil: Date.now() + 60000,
  }))
  const accept = vi.fn(async () => 'accepted' as const)
  const screen = await render(
    <CreateAgent
      pending={null}
      {...identity}
      source={{ kind: 'template', id: 'draft', revision: 'r1' }}
      offerId='small'
      eligible={[host]}
      quote={quote}
      status={async () => 'unknown' as const}
      accept={accept}
    />
  )
  await screen.getByRole('button', { name: 'Get quote' }).click()
  expect(quote).toHaveBeenCalledWith(
    expect.objectContaining({ placement: { kind: 'new', offerId: 'small' } })
  )
  await screen.getByRole('button', { name: 'Accept quote' }).click()
  expect(accept).toHaveBeenCalledWith('order', 'r2')
})
it('shows measured zero and omits unavailable desktop actions', async () => {
  const screen = await render(
    <Systems
      rows={[
        {
          target: { ...host, nodeId: null },
          agents,
          desktop: null,
          metrics: { cpuPercent: 0, memoryBytes: null, storageBytes: null },
          backup: { retentionDays: 7, lastSuccess: null },
        },
      ]}
      open={vi.fn()}
    />
  )
  await expect.element(screen.getByText('0%')).toBeVisible()
  expect(screen.getByRole('button').query()).toBeNull()
})

it('checks a recovered order without submitting it for payment', async () => {
  const accept = vi.fn(async () => 'accepted' as const)
  const status = vi.fn(async () => 'unaccepted' as const)
  const offer = {
    orderId: 'pending',
    quoteRevision: 'r',
    validUntil: Date.now() + 60000,
    amountMinor: 500,
    recurringMinor: 500,
    currency: 'AUD',
    usageTerms: 'Monthly',
  }
  const screen = await render(
    <CreateAgent
      {...identity}
      source={{ kind: 'template', id: 'draft', revision: 'r1' }}
      offerId='small'
      eligible={[]}
      pending={{ quote: offer, placement: { kind: 'new', offerId: 'small' } }}
      quote={async () => offer}
      status={status}
      accept={accept}
    />
  )
  await screen.getByRole('button', { name: 'Check order' }).click()
  expect(status).toHaveBeenCalledWith('pending', 'r')
  expect(accept).not.toHaveBeenCalled()
  await expect
    .element(screen.getByRole('button', { name: 'Accept quote' }))
    .toBeVisible()
})

it('quotes a new isolated machine on the chosen computer through the shared order control', async () => {
  const computer = {
    computerId: '6c708600-eaca-4ab7-a5c8-c9154a657b57',
    generation: 3,
    offerId: 'team',
  }
  const quote = vi.fn(async () => ({
    orderId: 'order',
    quoteRevision: '1',
    amountMinor: 0,
    recurringMinor: 0,
    currency: 'AUD',
    usageTerms: 'Local',
    validUntil: Date.now() + 60000,
  }))
  const s = await render(
    <CreateAgent
      {...identity}
      pending={null}
      computers={[{ ...computer, label: 'Office PC' }]}
      eligible={[host]}
      source={{ kind: 'template', id: 'writer', revision: '1' }}
      offerId='team'
      quote={quote}
      status={async () => 'unknown'}
      accept={async () => 'accepted'}
    />
  )
  await s
    .getByRole('combobox')
    .selectOptions(s.getByRole('option', { name: 'New gateway on Office PC' }))
  await expect
    .element(
      s.getByText(
        /2 vCPUs, 8 GiB of memory, a 120 GB system disk and a private 40 GB work disk/
      )
    )
    .toBeVisible()
  await s.getByRole('button', { name: 'Get quote' }).click()
  expect(quote).toHaveBeenCalledWith(
    expect.objectContaining({ placement: { kind: 'local', ...computer } })
  )
})
