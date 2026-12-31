import { createFileRoute } from '@tanstack/react-router'
import { StaffProvisioning } from '@/features/staff'

export const Route = createFileRoute('/_authenticated/staff/provisioning')({
  component: StaffProvisioning,
})
