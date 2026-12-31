import { useState } from 'react'
import { useMe } from '@/lib/api'
import {
  type Ticket,
  type TicketState,
  useStaffTickets,
} from '@/lib/support-api'
import { Button } from '@/components/ui/button'
import { Page, QueryView } from '@/components/page'
import { TicketTable } from '@/features/support'
import { TicketSheet } from '@/features/support/ticket'
import { ChatwootRecovery } from './chatwoot-recovery'
import { SupportCode } from './support-desk'

const filters: { value: TicketState | 'all'; label: string }[] = [
  { value: 'open', label: 'Needs us' },
  { value: 'waiting', label: 'With customer' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
]

export function StaffTicketTools() {
  const me = useMe()
  const desk = me.data?.supportDesk
  const allowed =
    !me.isError &&
    me.data?.staff &&
    (me.data.staffRole === 'admin' || me.data.staffRole === 'support')
  return (
    <Page title='Tickets'>
      {allowed && me.data?.supportClaims && desk ? (
        <div className='space-y-8'>
          <section className='max-w-xl space-y-4'>
            <h2 className='text-lg font-semibold'>
              Link an email or SMS request
            </h2>
            <p className='text-sm text-muted-foreground'>
              Paste the conversation link from Chatwoot. Reply with the code in
              that same conversation.
            </p>
            <SupportCode desk={desk} />
          </section>
          <ChatwootRecovery desk={desk} />
        </div>
      ) : me.isError ? (
        <p role='alert'>Ticket tools did not load.</p>
      ) : allowed ? (
        <p>Support desk is not connected.</p>
      ) : null}
    </Page>
  )
}

// The inbox stays out of the Staff routes while ticket handling is deferred.
export function StaffTickets() {
  const [state, setState] = useState<TicketState | 'all'>('open')
  const [shown, setShown] = useState<Ticket | null>(null)
  const list = useStaffTickets(state)
  return (
    <section className='space-y-2'>
      <div className='flex flex-wrap gap-2'>
        {filters.map((f) => (
          <Button
            key={f.value}
            size='sm'
            variant={state === f.value ? 'default' : 'outline'}
            aria-pressed={state === f.value}
            onClick={() => setState(f.value)}
          >
            {f.label}
          </Button>
        ))}
      </div>
      <QueryView query={list} what='The ticket list'>
        {(tickets) =>
          tickets.length === 0 ? (
            <p className='text-sm text-muted-foreground'>No tickets here.</p>
          ) : (
            <TicketTable tickets={tickets} onOpen={setShown} staff />
          )
        }
      </QueryView>
      <TicketSheet ticket={shown} staff onClose={() => setShown(null)} />
    </section>
  )
}
