import { useContext, useLayoutEffect, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { SidebarMenu } from '@/components/ui/sidebar'
import { InboxContext, type Session } from './pilot-context'
import { SignalsInbox } from './signals-inbox'
import { inboxNavigation } from './signals-navigation'

export function PilotInbox() {
  const session = useContext(InboxContext)
  return session ? (
    <Inbox key={JSON.stringify(session)} session={session} />
  ) : null
}

function Inbox({ session }: { session: Session }) {
  const [detail, set] = useState<{
    title: string
    label: string
    at: number
  } | null>(null)
  const [selection, select] = useState<{
    target: Session['targets'][number]
    occurrence: string
  } | null>(null)
  const { accountId, expiresAt } = session
  const props = inboxNavigation(
    () => session,
    (target, occurrence) => {
      set(null)
      select({ target, occurrence })
    }
  )
  useLayoutEffect(() => {
    if (!selection) return
    const { target, occurrence } = selection
    const controller = new AbortController()
    const path =
      '/api/accounts/' + encodeURIComponent(accountId) + '/notifications'
    void fetch(path, {
      signal: controller.signal,
      cache: 'no-store',
      redirect: 'error',
    })
      .then(async (response) => {
        if (!response.ok) return
        const { items } = (await response.json()) as {
          items: Parameters<NonNullable<typeof props>['label']>[0][]
        }
        const item = items.find(
          (i) =>
            i.occurrence === occurrence &&
            i.computerId === target.computerId &&
            i.gatewayId === target.gatewayId &&
            i.generation === target.generation &&
            i.agentId === target.agentId
        )
        if (item && !controller.signal.aborted && Date.now() < expiresAt)
          set({ title: item.title, label: target.label, at: item.at })
      })
      .catch(() => {})

    return () => controller.abort()
  }, [selection, accountId, expiresAt])
  if (!props) return null
  return (
    <SidebarMenu>
      <SignalsInbox {...props} />
      {detail && (
        <Dialog open onOpenChange={() => set(null)}>
          <DialogContent>
            <DialogTitle>{detail.title}</DialogTitle>
            <DialogDescription>
              {detail.label} · {new Date(detail.at).toLocaleString()}
            </DialogDescription>
          </DialogContent>
        </Dialog>
      )}
    </SidebarMenu>
  )
}
