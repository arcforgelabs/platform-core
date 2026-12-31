// Local Account boundary, console V0 revision 1 (dd722eae).
type Id = string
type Revision = string
type UnixMs = number
type Context = { version: 1; accountId: Id }
export type Host = { computerId: Id; gatewayId: Id; generation: number }
export type Agent = Host & { agentId: Id; upstreamAgentId: Id }
export type Target =
  | ({ scope: 'gateway' } & Host)
  | ({ scope: 'agent' } & Agent)
  | ({ scope: 'node'; nodeId: Id } & Host)
export type Inventory = Context & {
  inventoryRevision: Revision
  computer: Host
  agents: Agent[]
  pairedNodeIds: Id[]
  observedAt: UnixMs
}

type Capability =
  | 'discover'
  | 'telemetry'
  | 'agent.open'
  | 'agent.edit'
  | 'gateway.edit'
  | 'desktop.view'
  | 'desktop.control'
  | 'desktop.audio'
export type Access = Context &
  Host & {
    actorId: Id
    organisationRole: 'owner' | 'admin' | 'member'
    grantRevision: Revision
    capabilities: Capability[]
    expiresAt: UnixMs
  }

export type Preference = Context & {
  recipientId: Id
  category:
    'agent.ready' | 'backup.failed' | 'support.reply' | 'billing' | 'incident'
  channel: 'inbox' | 'email'
  enabled: boolean
  preferenceRevision: Revision
}
export type Delivery = Preference & {
  eventId: Id
  incidentId: Id | null
  target: Target | null
}
