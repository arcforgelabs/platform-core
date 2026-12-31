import { createFileRoute } from '@tanstack/react-router'
import { SystemsWorkspace } from '@/features/gateways/inventory'

export const Route = createFileRoute('/_authenticated/systems')({
  validateSearch: (
    s: Record<string, unknown>
  ): { account?: string; device?: string } => ({
    ...(typeof s.device === 'string' && s.device.length <= 128
      ? { device: s.device }
      : {}),
    ...(s.account === undefined
      ? {}
      : {
          account:
            typeof s.account === 'string' &&
            /^c[0-9a-hjkmnp-tv-z]{5}$/.test(s.account)
              ? s.account
              : '',
        }),
  }),
  component: SystemsWorkspace,
})
