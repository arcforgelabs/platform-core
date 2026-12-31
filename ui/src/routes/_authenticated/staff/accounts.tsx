import { createFileRoute } from '@tanstack/react-router'
import { StaffAccounts } from '@/features/staff'

export const Route = createFileRoute('/_authenticated/staff/accounts')({
  component: StaffAccounts,
})
