import { createContext } from 'react'
import type { Systems } from './systems'

type Agent = {
  computerId: string
  gatewayId: string
  generation: number
  agentId: string
  upstreamAgentId: string
  label: string
  canOpen: boolean
  canInspect?: boolean
}
export type Picker = {
  accountId: string
  actorId: string
  grantRevision: string
  agents: readonly Agent[]
  machines?: Parameters<typeof Systems>[0]['rows']
  denied?: boolean
  unavailable?: boolean
  inboxPlanned?: boolean
  customize?: boolean
  create: (() => void) | null
  // Server re-resolves the exact target and a verified origin at click time.
  resolve: (
    target: Omit<Agent, 'label' | 'canOpen'> & { scope: 'agent' },
    signal: AbortSignal
  ) => Promise<string>
}
// Only the release-owned authenticated shell supplies a snapshot. On account
// changes invalidate pending requests and publish an empty list immediately.
export const GatewayContext = createContext<Picker | null>(null)
