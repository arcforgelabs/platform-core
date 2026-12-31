import { createFileRoute } from '@tanstack/react-router'
import { StaffTicketTools } from '@/features/staff/tickets'

export const Route = createFileRoute('/_authenticated/staff/tickets')({
  component: StaffTicketTools,
})
