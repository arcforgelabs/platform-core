import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, type Claw, sendJson, WRITE_OUTCOME_UNKNOWN } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function ArchiveBox({
  claw,
  cancelling = false,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  claw: Claw
  cancelling?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const [typed, setTyped] = useState('')
  const client = useQueryClient()
  const restoring =
    claw.archive === 'archived' || claw.archive === 'restore-blocked'
  const verb = cancelling
    ? 'cancel-archive'
    : restoring
      ? 'unarchive'
      : 'archive'
  const title = cancelling
    ? 'Cancel archive for'
    : restoring
      ? 'Unarchive'
      : 'Archive'
  const request = useMutation({
    mutationFn: () =>
      sendJson<{ status: 'archiving' | 'unarchiving' | 'archive-cancelling' }>(
        'POST',
        `/api/high/claws/${encodeURIComponent(claw.name)}/${verb}`,
        { confirm: typed }
      ),
    onSuccess: ({ status }) => {
      client.setQueryData<Claw[]>(['claws'], (current) =>
        current?.map((box) =>
          box.name === claw.name ? { ...box, archive: status } : box
        )
      )
      onOpenChange(false)
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['claws'] }),
  })
  const fresh =
    request.error instanceof ApiError && request.error.status === 401

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && request.isPending) return
        if (!next) {
          setTyped('')
          request.reset()
        }
        onOpenChange(next)
      }}
    >
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        className='sm:max-w-md'
      >
        <DialogHeader>
          <DialogTitle>
            {title} {claw.label}
          </DialogTitle>
          <DialogDescription>
            {cancelling
              ? 'Platform will resume this agent if its original server is still available.'
              : restoring
                ? 'Platform will rebuild the server and restore the backup saved when you archived this agent.'
                : 'Platform will verify a backup, including Knowledge and Lossless, before removing the server. The agent stays in Platform while it is archived.'}
          </DialogDescription>
        </DialogHeader>
        <div className='grid gap-2'>
          <Label htmlFor={`archive-${claw.name}`}>
            Type {claw.name} to confirm
          </Label>
          <Input
            id={`archive-${claw.name}`}
            value={typed}
            autoComplete='off'
            onChange={(event) => setTyped(event.target.value)}
          />
          {request.error && (
            <p role='alert' className='text-sm text-destructive'>
              {fresh ? (
                <a
                  className='underline'
                  href={`/api/high/claws/${encodeURIComponent(claw.name)}/archive-ready`}
                >
                  Sign in again to continue
                </a>
              ) : request.error instanceof TypeError ? (
                WRITE_OUTCOME_UNKNOWN
              ) : (
                request.error.message
              )}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            variant={restoring ? 'default' : 'destructive'}
            disabled={typed !== claw.name || request.isPending || fresh}
            onClick={() => request.mutate()}
          >
            {cancelling ? 'Cancel archive' : `${title} agent`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
