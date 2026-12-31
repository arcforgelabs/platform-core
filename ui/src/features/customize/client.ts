import type { CustomizePage } from './index'

type Page = Parameters<typeof CustomizePage>[0]
type Target = Page['view']['target']
type Selection = Pick<Page, 'actorId' | 'accountId' | 'grantRevision'> & {
  target: Target
}

function matches(a: Target, b: Target) {
  return (
    a.scope === 'agent' &&
    b.scope === 'agent' &&
    a.computerId === b.computerId &&
    a.gatewayId === b.gatewayId &&
    a.generation === b.generation &&
    a.agentId === b.agentId &&
    a.upstreamAgentId === b.upstreamAgentId
  )
}

// The shell must abort on selection/grant change and discard the view on
// expiry. No inventory, draft or revision is cached across requests here.
export async function fetchCustomize(
  selection: Selection,
  signal: AbortSignal
) {
  const { accountId, actorId, grantRevision, target } = selection
  const { computerId, gatewayId, generation, agentId, upstreamAgentId } = target
  const path = '/api/accounts/' + encodeURIComponent(accountId) + '/customize'
  const params = new URLSearchParams({
    computerId,
    gatewayId,
    generation: String(generation),
    agentId,
    upstreamAgentId,
  })
  const options = {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    redirect: 'error',
  } as const
  const result = await fetch(path + '?' + params, options)
  if (!result.ok) return null
  const view = (await result.json()) as Page['view'] &
    Omit<Selection, 'target'> & { expiresAt: number }
  if (
    signal.aborted ||
    !view.ok ||
    view.accountId !== accountId ||
    view.actorId !== actorId ||
    view.grantRevision !== grantRevision ||
    !matches(view.target, target) ||
    !Number.isSafeInteger(view.expiresAt) ||
    view.expiresAt <= Date.now()
  )
    return null
  const preview: Page['preview'] = async (selected, expectedRevision, file) => {
    if (
      !view.canDraftName ||
      !matches(selected, target) ||
      view.profile?.revision !== expectedRevision ||
      Date.now() >= view.expiresAt ||
      file.size > 16384 ||
      file.type !== 'application/json'
    )
      return null
    const query = new URLSearchParams(params)
    query.set('expectedRevision', expectedRevision)
    query.set('grantRevision', grantRevision)
    const res = await fetch(path + '/preview?' + query, {
      ...options,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: file,
    })
    if (!res.ok) return null
    const plan = (await res.json()) as Awaited<ReturnType<Page['preview']>>
    return !signal.aborted &&
      Date.now() < view.expiresAt &&
      plan?.ok &&
      plan.actorId === actorId &&
      plan.accountId === accountId &&
      matches(plan.target, target) &&
      plan.expectedRevision === expectedRevision
      ? plan
      : null
  }
  return {
    accountId,
    actorId,
    grantRevision,
    view,
    preview,
    expiresAt: view.expiresAt,
    exportUrl: view.canDraftName ? path + '/export?' + params : null,
  }
}
