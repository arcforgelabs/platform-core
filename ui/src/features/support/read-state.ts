import { useEffect } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { sendJson } from '@/lib/api'
import type { Ticket } from '@/lib/support-api'

export function isUnread(ticket: Ticket, latest = ticket.latest) {
  return (
    !!latest &&
    (ticket.receipt?.messageId === latest.id
      ? ticket.receipt.unread
      : latest.kind === 'staff')
  )
}

export function useReadState(
  ticket?: Ticket,
  latest = ticket?.latest,
  opened = false
) {
  const client = useQueryClient()
  const account = ticket?.account
  const id = ticket?.id
  const messageId = latest?.id
  const unread = !!ticket && isUnread(ticket, latest)
  const enabled =
    !!account && !!id && !!messageId && ticket?.receipt !== undefined
  const { mutate, isPending, error, variables } = useMutation({
    mutationFn: async ({
      value,
      messageId,
    }: {
      value: boolean
      messageId: number
    }) => {
      if (!enabled) return
      const result = await sendJson<Ticket['receipt']>(
        'PUT',
        '/api/accounts/' + account + '/tickets/' + id + '/read',
        { messageId, unread: value }
      )
      if (result?.messageId !== messageId || result.unread !== value)
        throw Error('Read status was not saved.')
    },
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['tickets', account] }),
        client.invalidateQueries({ queryKey: ['ticket', id, account, false] }),
      ]),
  })
  useEffect(() => {
    if (!opened || !enabled || !unread || !messageId) return
    const read = () => {
      if (!document.hidden) {
        mutate({ value: false, messageId })
        document.removeEventListener('visibilitychange', read)
      }
    }
    document.addEventListener('visibilitychange', read)
    read()
    return () => document.removeEventListener('visibilitychange', read)
    // A manual reminder must survive refetches while the same message is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, enabled, account, id, messageId, mutate])
  return {
    unread,
    enabled,
    isPending,
    error:
      variables?.messageId !== messageId || unread === variables?.value
        ? null
        : error,
    retry: () => {
      if (variables && variables.messageId === messageId) mutate(variables)
    },
    markRead: () => {
      if (messageId) mutate({ value: false, messageId })
    },
    markUnread: () => {
      if (messageId) mutate({ value: true, messageId })
    },
  }
}
