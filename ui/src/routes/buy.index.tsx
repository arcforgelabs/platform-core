import { createFileRoute } from '@tanstack/react-router'
import { BuyMoved } from '@/features/checkout/checkout'

export const Route = createFileRoute('/buy/')({ component: BuyMoved })
