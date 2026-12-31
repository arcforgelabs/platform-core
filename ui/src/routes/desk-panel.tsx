import { createFileRoute } from '@tanstack/react-router'
import { SupportDeskPanel } from '@/features/staff/support-desk'

// The support desk frames this page beside each ticket (worker/support-desk.ts).
export const Route = createFileRoute('/desk-panel')({
  component: SupportDeskPanel,
})
