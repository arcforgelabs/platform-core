import { useRef } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  ApiError,
  demo,
  getJson,
  type Me,
  sendForm,
  sendJson,
  useMe,
} from './api'
import { pickedAccount } from './console-api'

// Support tickets (worker/routes/tickets.ts). open = Arc Forge acts next,
// waiting = the customer acts next, closed.
export type TicketState = 'open' | 'waiting' | 'closed'

export type Ticket = {
  receipt?: { messageId: number; unread: boolean } | null
  latest?: Pick<TicketMessage, 'id' | 'kind' | 'body'>
  id: string
  account: string
  box: string | null
  title: string
  state: TicketState
  openedBy: string
  openedName: string
  source: 'console' | 'agent'
  channel?: 'email' | 'sms'
  created: string
  updated: string
  // Missing on a request closed before the console recorded it.
  closedBy?: { name: string; kind: TicketMessage['kind']; at: string }
}

const requestChannelLabels = {
  email: 'Email',
  sms: 'Text',
  console: 'Console',
  agent: 'OpenClaw',
}

export function requestChannelLabel(
  ticket: Pick<Ticket, 'channel' | 'source'>
) {
  return requestChannelLabels[ticket.channel ?? ticket.source]
}

type TicketMessage = {
  chatRequest?: true
  id: number
  author: string
  kind: 'customer' | 'staff' | 'agent'
  originBox?: string
  hasImage?: boolean
  file?: { id: string; name: string; type: string; size: number }
  sessionLink?: string
  body: string
  at: string
}

export type TicketThread = {
  replyKeys?: boolean
  // Largest PDF or text file this request takes. Missing: it takes none.
  fileMax?: number
  ticket: Ticket
  messages: TicketMessage[]
  before?: string
}

const demoNote = 'Demo only. Support tickets are not sent in the demo.'

// The account the Support page is for: ?account= or the person's first.
async function accountId(client: ReturnType<typeof useQueryClient>) {
  const picked = pickedAccount()
  if (picked) return picked
  const me = client.getQueryData<Me>(['me']) ?? (await getJson<Me>('/api/me'))
  const id = me.accounts?.[0]?.id
  if (!id) throw new ApiError(404)
  return id
}

// The account's tickets, for ?account= or the person's first account.
export function useTickets(selectedAccount?: string) {
  const me = useMe()
  const account = selectedAccount ?? me.data?.accounts?.[0]?.id
  return useInfiniteQuery({
    queryKey: ['tickets', account],
    refetchInterval: 15000,
    enabled: demo || !!account,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      demo
        ? Promise.resolve({
            tickets: [] as Ticket[],
            creationKeys: false,
            nextCursor: null as string | null,
          })
        : getJson<{
            tickets: Ticket[]
            creationKeys: boolean
            nextCursor: string | null
          }>(
            '/api/accounts/' +
              account +
              '/tickets' +
              (pageParam ? '?cursor=' + encodeURIComponent(pageParam) : '')
          ),
    getNextPageParam: (page) => page.nextCursor,
    select: ({ pages }) =>
      Array.from(
        new Map(
          pages.flatMap((p) => p.tickets.map((t) => [t.id, t] as const))
        ).values()
      ),
  })
}

// staff: read through the staff route (any account).
export const threadPath = (
  t: Pick<Ticket, 'id' | 'account'>,
  staff: boolean
) =>
  staff
    ? `/api/staff/tickets/${t.id}`
    : `/api/accounts/${t.account}/tickets/${t.id}`

export function useTicket(
  ticket: Pick<Ticket, 'id' | 'account'> | null,
  staff = false
) {
  const id = ticket?.id ?? ''
  const account = ticket?.account ?? ''
  return useInfiniteQuery({
    queryKey: ['ticket', id, account, staff],
    enabled: !!id && !demo,
    refetchInterval: staff ? false : 15000,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const query = pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''
      return getJson<TicketThread>(threadPath({ id, account }, staff) + query)
    },
    getNextPageParam: (page) => page.before,
    select: ({ pages }) => {
      const messages = new Map<number, TicketMessage>()
      for (const page of [...pages].reverse()) {
        for (const message of page.messages) messages.set(message.id, message)
      }
      return {
        replyKeys: pages[0]!.replyKeys === true,
        fileMax: pages[0]!.fileMax,
        ticket: pages[0]!.ticket,
        messages: [...messages.values()],
      }
    },
  })
}

export function useCreateTicket() {
  const pending = useRef<{ payload: string; requestId?: string } | null>(null)
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: {
      title?: string
      image?: string
      body: string
      box: string | null
      // The box's own account (a card's Contact support); else the page's.
      account?: string
    }) => {
      if (demo) throw new Error(demoNote)
      const { account, ...body } = input
      const id = account ?? (await accountId(client))
      const payload = JSON.stringify([
        id,
        body.box,
        body.body,
        body.title,
        body.image,
      ])
      if (pending.current?.payload !== payload) {
        const list = client.getQueryData<{
          pages?: { creationKeys?: boolean }[]
        }>(['tickets', id])
        const me = client.getQueryData<
          Me & { accountFeatures?: Record<string, { creationKeys?: boolean }> }
        >(['me'])
        const enabled =
          list?.pages?.[0]?.creationKeys === true ||
          me?.accountFeatures?.[id]?.creationKeys === true
        pending.current = {
          payload,
          requestId: enabled || body.image ? crypto.randomUUID() : undefined,
        }
      }
      const attempt = pending.current
      const result = await sendJson<{ ticket: Ticket }>(
        'POST',
        `/api/accounts/${id}/tickets`,
        { ...body, requestId: attempt.requestId }
      )
      if (!result?.ticket?.id || result.ticket.account !== id)
        throw new Error('Could not confirm your request.')
      if (pending.current === attempt) pending.current = null
      return result
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['tickets'] }),
  })
}

export function useClaimSupportRequest(account?: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (code: string) => {
      if (!account || demo) throw new ApiError(404)
      return sendJson<{ ticket: { id: string } }>(
        'POST',
        `/api/accounts/${account}/tickets/claim`,
        { code }
      )
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['tickets'] }),
  })
}

export function useIssueSupportCode() {
  return useMutation({
    mutationFn: (input: {
      accountId?: number
      inboxId?: number
      conversationId: number
    }) =>
      sendJson<{ code: string; channel: 'email' | 'sms'; expiresAt: number }>(
        'POST',
        '/api/staff/tickets/issue-claim',
        input
      ),
  })
}

export type ChatwootRetry = {
  id: string
  kind: 'message' | 'conversation'
  attemptedAt: number
}

export type ChatwootPendingSend = {
  id: string
  ticketId: string
  account: string
  title: string
  conversationId: number | null
  contactId: number | null
  excerpt: string | null
  canRetry: boolean
} & (
  | ChatwootRetry
  | { kind: 'destination'; attemptedAt: number }
  | { kind: 'queued'; attemptedAt: null }
)

const pendingSendsKey = ['chatwoot-pending-sends'] as const
const recoveryPath = '/api/staff/tickets/chatwoot-recovery'
export function useChatwootPendingSends() {
  return useQuery({
    queryKey: pendingSendsKey,
    queryFn: () =>
      getJson<{ accountId: number; sends: ChatwootPendingSend[] }>(
        recoveryPath
      ),
    refetchInterval: 60_000,
  })
}

export function useRetryChatwootSend() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, kind, attemptedAt }: ChatwootRetry) =>
      sendJson<{ result: string }>('POST', recoveryPath, {
        id,
        kind,
        attemptedAt,
        checked: true,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: pendingSendsKey }),
  })
}

// A reply, or a state change. A staff reply may also set the state.
export function useTicketAction(
  ticket: Pick<Ticket, 'id' | 'account'> & Partial<Pick<Ticket, 'updated'>>,
  staff = false,
  replyKeys = false
) {
  const client = useQueryClient()
  const pending = useRef<{
    path: string
    image?: string
    file?: File
    body: string
    requestId: string
  } | null>(null)
  return useMutation({
    mutationFn: async (
      input:
        | { body: string; image?: string; file?: File; state?: TicketState }
        | { state: TicketState }
    ) => {
      if (demo) throw new Error(demoNote)
      const path = threadPath(ticket, staff)
      if (!staff && 'body' in input && (replyKeys || pending.current)) {
        if (
          !pending.current ||
          pending.current.path !== path ||
          pending.current.body !== input.body ||
          pending.current.image !== input.image ||
          pending.current.file !== input.file
        )
          pending.current = {
            path,
            body: input.body,
            image: input.image,
            file: input.file,
            requestId: crypto.randomUUID(),
          }
        const attempt = pending.current
        let result: { messageId: number }
        if (input.file) {
          const form = new FormData()
          form.set('body', input.body)
          form.set('requestId', attempt.requestId)
          form.set('file', input.file)
          result = await sendForm(path + '/files', form)
        } else
          result = await sendJson('POST', path + '/messages', {
            body: input.body,
            image: input.image,
            requestId: attempt.requestId,
          })
        if (!Number.isSafeInteger(result.messageId) || result.messageId <= 0)
          throw new Error('Could not confirm your reply.')
        if (pending.current === attempt) pending.current = null
        return result
      }
      return 'body' in input
        ? sendJson('POST', `${path}/messages`, input)
        : sendJson(
            'PUT',
            path,
            staff ? input : { ...input, expectedUpdated: ticket.updated }
          )
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        void client.invalidateQueries({ queryKey: ['ticket', ticket.id] })
        void client.invalidateQueries({ queryKey: ['tickets'] })
      }
    },
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['ticket', ticket.id] }),
        client.invalidateQueries({ queryKey: ['tickets'] }),
        client.invalidateQueries({ queryKey: ['staff-tickets'] }),
        client.invalidateQueries({ queryKey: pendingSendsKey }),
      ]),
  })
}

// The staff list: every account's tickets in one state, or all.
export function useStaffTickets(state: TicketState | 'all') {
  return useQuery({
    queryKey: ['staff-tickets', state],
    queryFn: async () =>
      (
        await getJson<{ tickets: Ticket[] }>(
          state === 'all'
            ? '/api/staff/tickets'
            : `/api/staff/tickets?state=${state}`
        )
      ).tickets,
  })
}
