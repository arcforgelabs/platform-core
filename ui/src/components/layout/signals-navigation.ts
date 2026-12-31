import type { SignalsInbox } from './signals-inbox'

type Props = Parameters<typeof SignalsInbox>[0]
type Target = {
  accountId: string
  computerId: string
  gatewayId: string
  generation: number
  agentId: string | null
  label: string
}
type Session = Pick<
  Props,
  'accountId' | 'recipient' | 'grantRevision' | 'expiresAt'
>

// Read the live, already filtered snapshot again on click. Do not retain
// a target across an account switch, revocation or gateway rebuild.
export function inboxNavigation(
  current: () => (Session & { targets: readonly Target[] }) | null,
  open: (target: Target, occurrence: string) => void
): Props | null {
  const snapshot = current()
  if (!snapshot) return null
  const { accountId, recipient, grantRevision, expiresAt } = snapshot
  if (
    !accountId ||
    !recipient ||
    !grantRevision ||
    !Number.isSafeInteger(expiresAt) ||
    Date.now() >= expiresAt
  )
    return null
  function resolve(item: Parameters<Props['label']>[0]) {
    const live = current()
    if (
      !live ||
      live.accountId !== accountId ||
      live.recipient !== recipient ||
      live.grantRevision !== grantRevision ||
      !(Math.min(expiresAt, live.expiresAt) > Date.now())
    )
      return null
    const matches = live.targets.filter(
      (t) =>
        t.accountId === accountId &&
        t.computerId === item.computerId &&
        t.gatewayId === item.gatewayId &&
        t.generation === item.generation &&
        t.agentId === item.agentId
    )
    return matches.length === 1 ? matches[0] : null
  }
  return {
    accountId,
    recipient,
    grantRevision,
    expiresAt,
    label: (item) => resolve(item)?.label ?? null,
    openDetails: (item) => {
      const target = resolve(item)
      if (target) open(target, item.occurrence)
    },
  }
}
