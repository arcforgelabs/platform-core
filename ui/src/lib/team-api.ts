import { useMutation, useQueryClient } from '@tanstack/react-query'
import { demo, sendJson } from './api'
import { pickedAccount, type Team, teamKey } from './console-api'

export type { Team } from './console-api'

export type InviteInput = {
  email: string
  role: 'member' | 'admin'
  claws: string[]
}

// Live: the Worker checks the caller's role and sends the Keycloak invite
// (email only; the person joins as a User, and box access is set after they
// join). Demo: the cache holds a preview and nothing is sent.
export function useInvite(displayed: Team) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: InviteInput) => {
      if (!demo) {
        const team = displayed
        if (!team?.account)
          throw new Error('The team list is unavailable. Reload and try again.')
        await sendJson('POST', `/api/accounts/${team.account.id}/invites`, {
          email: input.email,
        })
        await client.invalidateQueries({ queryKey: ['team'] })
        return team
      }
      const team = client.getQueryData<Team>(teamKey(pickedAccount()))
      if (!team)
        throw new Error('The team list is unavailable. Reload and try again.')
      const email = input.email.trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        throw new Error('Enter a valid email address.')
      if (team.members.some((m) => m.email.toLowerCase() === email))
        throw new Error(
          'This person is already on the team. Use another email.'
        )
      if (
        team.seatsIncluded !== null &&
        team.members.length >= team.seatsIncluded
      )
        throw new Error('No seats are free. View billing before you try again.')
      if (
        !input.claws.length ||
        input.claws.some((name) => !team.claws.some((c) => c.name === name))
      )
        throw new Error('Choose at least one available agent.')
      const next: Team = {
        ...team,
        members: [
          ...team.members,
          {
            email,
            name: email,
            role: input.role,
            claws: [...new Set(input.claws)],
            invited: true,
          },
        ],
      }
      client.setQueryData(teamKey(pickedAccount()), next)
      return next
    },
  })
}

// Send an open invite again (a new link; the old one stops), or take it
// back. Owner and Admin only; the Worker checks.
export function useInviteAction() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: {
      accountId: string
      inviteId: string
      action: 'resend' | 'cancel'
    }) => {
      const base = `/api/accounts/${input.accountId}/invites/${input.inviteId}`
      if (input.action === 'resend') await sendJson('POST', `${base}/resend`)
      else await sendJson('DELETE', base)
      await client.invalidateQueries({ queryKey: ['team'] })
      return input.action
    },
  })
}
