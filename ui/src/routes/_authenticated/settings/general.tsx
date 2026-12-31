import { createFileRoute } from '@tanstack/react-router'
import { validateDone } from '@/features/settings/components/account'
import { SettingsGeneral } from '@/features/settings/general'

export const Route = createFileRoute('/_authenticated/settings/general')({
  validateSearch: validateDone,
  component: SettingsGeneral,
})
