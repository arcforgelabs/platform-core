import { createFileRoute } from '@tanstack/react-router'
import { validateDone } from '@/features/settings/components/account'
import { SettingsSecurity } from '@/features/settings/security'

export const Route = createFileRoute('/_authenticated/settings/security')({
  validateSearch: validateDone,
  component: SettingsSecurity,
})
