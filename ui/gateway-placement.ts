export type GatewayTarget = {
  computerId: string
  gatewayId: string
  generation: number
}

// An enrolled computer can supply a *new* machine. A shared Gateway already
// exists. Never use either one as a fallback for the other.
export type LocalPlacement = {
  kind: 'local'
  draft?: { name: string; grantRevision: string }
  offerId: string
  computerId: string
  generation: number
}
export type Placement =
  | { kind: 'new'; offerId: string }
  | { kind: 'existing'; host: GatewayTarget }
  | LocalPlacement

export function localKey(p: LocalPlacement) {
  if (
    !['team', 'team-plus', 'team-max'].includes(p.offerId) ||
    typeof p.computerId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      p.computerId
    ) ||
    !Number.isSafeInteger(p.generation) ||
    p.generation < 1
  )
    throw new Error('invalid')
  return [p.computerId, String(p.generation), p.offerId]
}

export function onComputer(p: LocalPlacement, host: GatewayTarget) {
  return p.computerId === host.computerId && p.generation === host.generation
}
