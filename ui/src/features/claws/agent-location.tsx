import type { Claw } from '@/lib/api'
import { states } from './agent-labels'

export type LocalPlacement = {
  status: keyof typeof states
  lastSeen?: number | null
  connecting?: boolean
  restored?: boolean

  reconnect?: () => void
  disconnecting?: boolean
  poweredDown?: boolean
}
export function AgentLocation({
  claw,
  placement,
}: {
  claw: Claw
  placement?: LocalPlacement
}) {
  return (
    <span className='sr-only'>
      {placement
        ? states[placement.status].label
        : claw.status || 'Status unknown'}
    </span>
  )
}
