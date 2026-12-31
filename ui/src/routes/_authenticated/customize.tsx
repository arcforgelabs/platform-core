import { createFileRoute } from '@tanstack/react-router'
import { CustomizeWorkspace } from '@/features/gateways/workspaces'

export const Route = createFileRoute('/_authenticated/customize')({
  validateSearch: (
    s: Record<string, unknown>
  ): {
    section?: 'templates' | 'plugins' | 'skills' | 'settings'
    account?: string
    agent?: string
    template?: string
  } => ({
    ...(s.section === 'templates' ||
    s.section === 'skills' ||
    s.section === 'plugins' ||
    s.section === 'settings'
      ? { section: s.section }
      : s.section === 'workshop'
        ? { section: 'skills' }
        : {}),
    ...(typeof s.agent === 'string' ? { agent: s.agent } : {}),
    ...(s.section === 'templates' && typeof s.template === 'string'
      ? { template: s.template }
      : {}),
    ...(typeof s.account === 'string' ? { account: s.account } : {}),
  }),
  component: CustomizeWorkspace,
})
