import { createFileRoute, redirect } from '@tanstack/react-router'

// Preserve bookmarked account links without keeping a second checkout screen.
export const Route = createFileRoute('/_authenticated/accounts/$account/buy')({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: '/create-agent',
      search: { account: params.account },
      replace: true,
    })
  },
})
