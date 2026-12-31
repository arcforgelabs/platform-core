import { createFileRoute } from '@tanstack/react-router'
import { AgentsPage } from '@/features/gateways/pilot'

export const Route = createFileRoute('/_authenticated/agents')({
  validateSearch: (
    s: Record<string, unknown>
  ): {
    account?: string
    local?: string
    cloud?: string
    backup?: string
    tool?: 'import'
  } => ({
    ...(typeof s.cloud === 'string' ? { cloud: s.cloud } : {}),
    ...(typeof s.local === 'string' ? { local: s.local } : {}),
    ...(typeof s.account === 'string' ? { account: s.account } : {}),
    ...(s.tool === 'import'
      ? { tool: 'import' }
      : typeof s.backup === 'string' && s.backup
        ? { backup: s.backup }
        : {}),
  }),
  component: AgentsPage,
})
