import { type Check, type Claw } from './api'

// The state of an agent's latest check, for the status lines (
// 24 Nov 2026). An agent that has not reported is "unknown" (yellow), not
// offline. "off" (grey) is for an agent the person turned off; no box
// reports that yet.
export type LineState = Check['state'] | 'off'

export function lastState(claw: Claw): LineState {
  const last = claw.checks?.[claw.checks.length - 1]
  if (last) return last.state
  if (claw.status === 'online') return 'ok'
  if (claw.status === 'offline') return 'down'
  if (claw.status === 'off') return 'off'
  return 'unknown'
}

export const lineColor: Record<LineState, string> = {
  ok: 'bg-ok',
  unknown: 'bg-warn',
  down: 'bg-destructive',
  off: 'bg-muted-foreground/40',
}

export function agentNotice(agent: Claw) {
  if (agent.status === 'offline') return 'Gateway offline'
  if (agent.connection === 'stale') return 'Connection lost'
  if (agent.connection === 'unknown') return 'Status unknown'
  if (agent.nameUpdate?.state === 'failed') return 'Rename failed'
  return null
}
