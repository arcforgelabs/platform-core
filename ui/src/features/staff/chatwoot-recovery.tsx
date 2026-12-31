import { useState } from 'react'
import {
  type ChatwootPendingSend,
  type ChatwootRetry,
  type Ticket,
  useChatwootPendingSends,
  useRetryChatwootSend,
} from '@/lib/support-api'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { TicketSheet } from '@/features/support/ticket'

export function ChatwootRecovery({ desk }: { desk: string }) {
  const [ticket, setTicket] = useState<Pick<Ticket, 'id' | 'account'> | null>(
    null
  )
  const pending = useChatwootPendingSends()
  const retry = useRetryChatwootSend()
  const accountId = pending.data?.accountId
  const sends = pending.data?.sends ?? []
  if (!sends.length && !pending.error && !retry.data && !ticket) return null
  return (
    <section className='max-w-xl space-y-4'>
      <h2 className='text-lg font-semibold'>Chatwoot items to review</h2>
      {pending.error && (
        <p role='alert' className='text-sm text-destructive'>
          The review list is temporarily unavailable.
        </p>
      )}
      {retry.data && (
        <p role='status' className='text-sm text-muted-foreground'>
          {retry.data.result === 'queued'
            ? 'Queued to send again.'
            : retry.data.result === 'held'
              ? 'Sync paused because Chatwoot contact verification changed.'
              : retry.data.result === 'idle'
                ? 'This send is no longer available for retry.'
                : 'The send has been reconciled.'}
        </p>
      )}
      {retry.error && (
        <p role='alert' className='text-sm text-destructive'>
          {retry.error.message}
        </p>
      )}
      {accountId &&
        sends.map((send) => (
          <SendReview
            key={`${send.kind}/${send.id}/${send.attemptedAt}`}
            desk={desk}
            accountId={accountId}
            send={send}
            busy={retry.isPending}
            onRetry={retry.mutate}
            onOpen={() =>
              setTicket({ id: send.ticketId, account: send.account })
            }
          />
        ))}
      <TicketSheet ticket={ticket} staff onClose={() => setTicket(null)} />
    </section>
  )
}

function SendReview({
  desk,
  accountId,
  send,
  busy,
  onRetry,
  onOpen,
}: {
  desk: string
  accountId: number
  send: ChatwootPendingSend
  busy: boolean
  onRetry: (send: ChatwootRetry) => void
  onOpen: () => void
}) {
  const [checked, setChecked] = useState(false)
  const resource = send.conversationId
    ? `conversations/${send.conversationId}`
    : send.contactId
      ? `contacts/${send.contactId}`
      : null
  const checkbox = `chatwoot-review-${send.kind}-${send.id}`
  return (
    <div className='space-y-3 rounded-lg border bg-card p-4'>
      <p className='font-medium'>{send.title}</p>
      {send.excerpt && (
        <p className='text-sm whitespace-pre-wrap text-muted-foreground'>
          {send.excerpt}
        </p>
      )}
      <div className='flex flex-wrap items-center gap-3'>
        <Button type='button' size='sm' variant='outline' onClick={onOpen}>
          Open in Platform
        </Button>
        {resource && (
          <a
            href={`${desk}/app/accounts/${accountId}/${resource}`}
            target='_blank'
            rel='noreferrer'
            className='inline-block text-sm underline underline-offset-2'
          >
            Check in Chatwoot
          </a>
        )}
      </div>
      {send.kind === 'queued' ? (
        <p className='text-sm text-muted-foreground'>
          This request is still queued for Chatwoot. You can answer it in
          Platform.
        </p>
      ) : send.kind === 'destination' ? (
        <p className='text-sm text-muted-foreground'>
          Sync paused because Chatwoot contact verification changed. Continue
          the existing request in Platform Support.
        </p>
      ) : !send.canRetry ? (
        <p className='text-sm text-muted-foreground'>
          Check the Platform API inbox setup before retrying this send.
        </p>
      ) : (
        <>
          <div className='flex items-start gap-2'>
            <input
              id={checkbox}
              type='checkbox'
              className='mt-0.5 size-4 shrink-0'
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            <Label htmlFor={checkbox}>
              I checked and found no{' '}
              {send.kind === 'message'
                ? 'copy of this message'
                : 'conversation for this request'}
              .
            </Label>
          </div>
          <Button
            type='button'
            size='sm'
            variant='outline'
            disabled={busy || !checked}
            onClick={() => {
              setChecked(false)
              onRetry(send)
            }}
          >
            Retry send
          </Button>
        </>
      )}
    </div>
  )
}
