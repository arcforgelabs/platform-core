import { FIELDS } from '../connector/contract'
import type { AgentProfile } from './templates'

// Local projections of console V0 revision 1 (dd722eae). The planning tree
// isn't shipped. All inputs except the selector and edit come from services.
type Host = { computerId: string; gatewayId: string; generation: number }
type Agent = Host & { agentId: string; upstreamAgentId: string }
type AgentTarget = Agent & { scope: 'agent' }
type GatewayTarget = Host & { scope: 'gateway' }
type Account = { version: 1; accountId: string }
type Access = Account &
  Host & {
    actorId: string
    grantRevision: string
    capabilities: readonly string[]
    expiresAt: number
  }

type Snapshot<T, Data> = Account & {
  target: T
  revision: string
  observedAt: number
  data: Data
}

type Plugin = {
  id: string
  bundled: boolean
  enabled: boolean
  status: 'loaded' | 'disabled' | 'failed' | 'unknown'
  restartRequired: boolean | null
}
type Skill = {
  id: string
  origin: 'workspace' | 'shared' | 'bundled' | 'other'
  eligible: boolean
  missingRequirements: number
}

// Only verified, normalized, customer-safe snapshots. Missing methods and
// failed reads leave the corresponding snapshot absent, never an empty list.
type Reports = {
  plugins?: Snapshot<GatewayTarget, readonly Plugin[]>
  skills?: Snapshot<AgentTarget, readonly Skill[]>
  profile?: Snapshot<AgentTarget, AgentProfile>
}

export type CustomizeContext = Account & {
  enabled?: boolean
  actorId: string
  now: number
  access: Access | null
  inventory: (Account & { computer: Host; agents: readonly Agent[] }) | null
  reports: Reports
}

function settings(input: AgentProfile['defaults']) {
  if (!input) return undefined
  const { avatar, model, voice, tools, skills } = input
  return {
    avatar,
    model,
    voice,
    tools: tools?.slice(),
    skills: skills?.slice(),
  }
}

function sameHost(a: Host, b: Host) {
  return (
    a.computerId === b.computerId &&
    a.gatewayId === b.gatewayId &&
    a.generation === b.generation
  )
}

function sameAgent(a: Agent, b: Agent) {
  return (
    sameHost(a, b) &&
    a.agentId === b.agentId &&
    a.upstreamAgentId === b.upstreamAgentId
  )
}

function snapshot<T extends GatewayTarget | AgentTarget, Data>(
  ctx: CustomizeContext,
  target: T,
  report: Snapshot<T, Data> | undefined,
  project: (data: Data) => Data
) {
  if (
    !report ||
    report.version !== 1 ||
    report.accountId !== ctx.accountId ||
    !sameHost(report.target, target) ||
    report.target.scope !== target.scope ||
    (target.scope === 'agent' &&
      (report.target.scope !== 'agent' || !sameAgent(report.target, target))) ||
    !report.revision ||
    !Number.isSafeInteger(report.observedAt) ||
    report.observedAt > ctx.now ||
    report.observedAt < 0
  )
    return null

  return {
    target,
    revision: report.revision,
    observedAt: report.observedAt,
    stale: ctx.now - report.observedAt >= 180_000,
    data: project(report.data),
  }
}

function failure(
  code: 'unavailable' | 'not_found' | 'expired' | 'denied' | 'invalid'
) {
  return { ok: false, code } as const
}

export function readCustomize(ctx: CustomizeContext, selected: AgentTarget) {
  const { access, inventory, reports, now } = ctx
  if (ctx.enabled !== true) return failure('unavailable')
  if (!selected || selected.scope !== 'agent') return failure('invalid')
  if (
    !ctx.actorId ||
    !ctx.accountId ||
    !access ||
    access.version !== 1 ||
    ctx.version !== 1 ||
    access.accountId !== ctx.accountId ||
    access.actorId !== ctx.actorId ||
    !access.capabilities.includes('discover') ||
    !sameHost(access, selected)
  )
    return failure('not_found')
  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(access.expiresAt) ||
    now >= access.expiresAt
  )
    return failure('expired')
  if (!access.capabilities.includes('agent.open')) return failure('denied')
  if (!inventory) return failure('unavailable')
  if (
    inventory.version !== 1 ||
    inventory.accountId !== ctx.accountId ||
    !sameHost(inventory.computer, selected) ||
    !Number.isSafeInteger(selected.generation) ||
    selected.generation <= 0 ||
    !selected.computerId ||
    !selected.gatewayId ||
    !selected.agentId ||
    !selected.upstreamAgentId
  )
    return failure('not_found')

  // Both identifiers must resolve uniquely on this generation. Never fall
  // back to the default agent, even when it is the only visible sibling.
  const matches = inventory.agents.filter(
    (a) =>
      sameHost(a, selected) &&
      (a.agentId === selected.agentId ||
        a.upstreamAgentId === selected.upstreamAgentId)
  )
  if (matches.length !== 1 || !sameAgent(matches[0], selected))
    return failure('not_found')

  const { computerId, gatewayId, generation } = inventory.computer
  const host = { computerId, gatewayId, generation }
  const gateway: GatewayTarget = { ...host, scope: 'gateway' }
  const { agentId, upstreamAgentId } = matches[0]
  const agent: AgentTarget = {
    ...host,
    scope: 'agent',
    agentId,
    upstreamAgentId,
  }
  const profile = snapshot(
    ctx,
    agent,
    reports.profile,
    ({ name, defaults, overrides }) => ({
      defaults: settings(defaults),
      overrides: settings(overrides),
      name,
    })
  )
  return {
    ok: true,
    target: agent,
    plugins: snapshot(ctx, gateway, reports.plugins, (items) =>
      items.map(({ id, bundled, enabled, status, restartRequired }) => ({
        id,
        bundled,
        enabled,
        status,
        restartRequired,
      }))
    ),
    skills: snapshot(ctx, agent, reports.skills, (items) =>
      items.map(({ id, origin, eligible, missingRequirements }) => ({
        id,
        origin,
        eligible,
        missingRequirements,
      }))
    ),
    profile,
    canDraftName:
      access.capabilities.includes('agent.edit') &&
      !!access.grantRevision &&
      !!profile &&
      !profile.stale,
    // Connector v1 cannot target an arbitrary agent or confirm publication.
    canPublish: false,
    canManagePlugins: false,
    canManageSkills: false,
  } as const
}

// This is a local preview, never a Change or an Applied receipt. No health
// decision is needed to draft offline. Publishing needs new server checks.
export function draftAgentName(
  ctx: CustomizeContext,
  edit: Account & {
    actorId: string
    target: AgentTarget
    grantRevision: string
    expectedRevision: string
    name: string
    picture?: string
  }
) {
  if (
    !edit ||
    edit.version !== 1 ||
    edit.accountId !== ctx.accountId ||
    edit.actorId !== ctx.actorId
  )
    return failure('not_found')
  const view = readCustomize(ctx, edit.target)
  if (!view.ok) return view
  if (!view.profile || view.profile.stale) return failure('unavailable')
  if (
    !view.canDraftName ||
    !ctx.access ||
    ctx.access.grantRevision !== edit.grantRevision
  )
    return failure('denied')
  if (
    typeof edit.expectedRevision !== 'string' ||
    !edit.expectedRevision ||
    (edit.picture !== undefined &&
      (typeof edit.picture !== 'string' ||
        !/^[a-f0-9]{64}$/.test(edit.picture) ||
        edit.name !== view.profile.data.name)) ||
    !FIELDS['agent.name'].check(edit.name, 'console')
  )
    return failure('invalid')
  if (edit.expectedRevision !== view.profile.revision)
    return {
      ok: false,
      code: 'conflict',
      currentRevision: view.profile.revision,
    } as const
  return {
    ok: true,
    draft: {
      version: 1,
      accountId: ctx.accountId,
      actorId: ctx.actorId,
      target: view.target,
      grantRevision: ctx.access.grantRevision,
      expectedRevision: view.profile.revision,
      patch: {
        'agent.name': edit.name,
        ...(edit.picture ? { 'agent.picture': edit.picture } : {}),
      },
    },
  } as const
}
