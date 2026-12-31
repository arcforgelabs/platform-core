import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Ellipsis,
  Link2,
  ExternalLink,
  Eye,
  Pencil,
  Pin,
  PinOff,
  ListTree,
  Mail,
  MailOpen,
} from 'lucide-react'
import { toast } from 'sonner'
import { sendJson } from '@/lib/api'
import type { Ticket } from '@/lib/support-api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuShortcut,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { usePins } from './pins'
import { useReadState } from './read-state'

export function RequestActions({
  ticket,
  latest,
  details,
  toggleDetails,
}: {
  ticket: Ticket
  latest?: Ticket['latest']
  details: boolean
  toggleDetails: () => void
}) {
  const { pinned, toggle, enabled } = usePins(ticket.account)
  const fixed = pinned.includes(ticket.id)
  const read = useReadState(ticket, latest)
  useEffect(() => {
    if (read.error) toast.error('Could not update read status.')
  }, [read.error])
  const client = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  const [original, setOriginal] = useState(ticket.title)
  const rename = useMutation({
    mutationFn: (title: string) =>
      sendJson(
        'PUT',
        '/api/accounts/' + ticket.account + '/tickets/' + ticket.id,
        { title, expectedTitle: original }
      ),
    onSuccess: async () => {
      await Promise.all(
        [
          ['ticket', ticket.id],
          ['tickets', ticket.account],
          ['staff-tickets'],
        ].map((queryKey) => client.invalidateQueries({ queryKey }))
      )
      setDraft(null)
    },
  })
  const link = new URL('/support', window.location.origin)
  link.search = new URLSearchParams({
    account: ticket.account,
    ticket: ticket.id,
  }).toString()
  const title = draft?.trim() || ''
  const disabled = !title || title === original || rename.isPending
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size='icon'
            variant='ghost'
            className='size-7 shrink-0 rounded-full text-muted-foreground'
            aria-label={'Actions for ' + ticket.title}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align='end'
          sideOffset={6}
          onKeyDown={(event) => {
            if (
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.nativeEvent.isComposing ||
              event.repeat
            )
              return
            const key = event.key.toLowerCase()
            if (!['p', 'r', 'u'].includes(key)) return
            const item = event.currentTarget.querySelector<HTMLElement>(
              '[data-shortcut="' + key + '"]:not([data-disabled])'
            )
            if (item) {
              event.preventDefault()
              item.click()
            }
          }}
          className='w-[220px] rounded-xl p-1 shadow-xl [&_[role=menuitem]]:min-h-7 [&_[role=menuitem]]:gap-2 [&_[role=menuitem]]:rounded-lg [&_[role=menuitem]]:px-2 [&_[role=menuitem]]:py-1 [&_[role=menuitem]]:text-[13px] pointer-coarse:[&_[role=menuitem]]:min-h-11'
        >
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Eye className='size-4 text-muted-foreground' />
              View
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className='rounded-xl p-1'>
              <DropdownMenuItem
                className='py-1 text-[13px] pointer-coarse:min-h-11'
                onSelect={toggleDetails}
              >
                <ListTree />
                {details ? 'Hide details' : 'Show details'}
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          {enabled && (
            <DropdownMenuItem
              data-shortcut='p'
              onSelect={() => toggle(ticket.id)}
            >
              {fixed ? <PinOff /> : <Pin />}
              {fixed ? 'Unpin chat' : 'Pin chat'}
              <DropdownMenuShortcut aria-hidden>P</DropdownMenuShortcut>
            </DropdownMenuItem>
          )}

          <DropdownMenuItem
            data-shortcut='r'
            onSelect={() => {
              rename.reset()
              setOriginal(ticket.title)
              setDraft(ticket.title)
            }}
          >
            <Pencil />
            Rename<DropdownMenuShortcut aria-hidden>R</DropdownMenuShortcut>
          </DropdownMenuItem>
          {read.enabled && (
            <DropdownMenuItem
              data-shortcut='u'
              disabled={read.isPending}
              onSelect={() =>
                read.unread ? read.markRead() : read.markUnread()
              }
            >
              {read.unread ? <MailOpen /> : <Mail />}
              {read.unread ? 'Mark as read' : 'Mark as unread'}
              <DropdownMenuShortcut aria-hidden>U</DropdownMenuShortcut>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={async () => {
              try {
                await navigator.clipboard.writeText(link.href)
                toast.success('Link copied')
              } catch {
                toast.error('Could not copy link')
              }
            }}
          >
            <Link2 />
            Copy link
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={link.href} target='_blank' rel='noopener noreferrer'>
              <ExternalLink />
              Open in new tab
            </a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (!open && !rename.isPending) setDraft(null)
        }}
      >
        <DialogContent className='sm:max-w-sm' aria-describedby={undefined}>
          <DialogTitle>Rename request</DialogTitle>
          <form
            className='space-y-4'
            onSubmit={(e) => {
              e.preventDefault()
              if (!disabled) rename.mutate(title)
            }}
          >
            <Input
              aria-label='Request title'
              maxLength={120}
              value={draft ?? ''}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setDraft(e.target.value)}
              disabled={rename.isPending}
            />
            {rename.error && (
              <p role='alert' className='text-sm text-destructive'>
                {rename.error.message}
              </p>
            )}
            <DialogFooter>
              <Button
                type='button'
                variant='ghost'
                disabled={rename.isPending}
                onClick={() => setDraft(null)}
              >
                Cancel
              </Button>
              <Button type='submit' disabled={disabled}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
