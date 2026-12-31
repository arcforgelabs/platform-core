import { createFileRoute } from '@tanstack/react-router'
import { StaffLayout } from '@/features/staff'

export const Route = createFileRoute('/_authenticated/staff')({
  component: StaffLayout,
})
