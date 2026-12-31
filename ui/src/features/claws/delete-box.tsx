import { useState } from 'react'
import {
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  ApiError,
  type Claw,
  WRITE_OUTCOME_UNKNOWN,
  demo,
  sendJson,
} from '@/lib/api'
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

// Only a verified 401 asks for the customer's own fresh sign-in.
// A lost write response has an unknown outcome, not a sign-in diagnosis.
const SIGN_IN_AGAIN = 'sign in again'
const freshHref = (back: string) =>
  `/api/high/ready?to=${encodeURIComponent(back)}`

function useDeleteBox(claw: Claw) {
  const client = useQueryClient()
  return useMutation({
    mutationKey: ['delete-box', claw.name],
    gcTime: Infinity,
    retry: false,
    mutationFn: async () => {
      if (demo) return
      try {
        await sendJson(
          'POST',
          `/api/high/claws/${encodeURIComponent(claw.name)}/removal`,
          { confirm: claw.name }
        )
      } catch (e) {
        // eslint-disable-next-line preserve-caught-error
        if (e instanceof TypeError) throw new Error(WRITE_OUTCOME_UNKNOWN)
        if (e instanceof ApiError && e.status === 401)
          // eslint-disable-next-line preserve-caught-error
          throw new Error(SIGN_IN_AGAIN)
        throw e
      }
    },
    onError: (error) => {
      if (error.message !== WRITE_OUTCOME_UNKNOWN) return
      // Settle uncertainty only on a fresh successful removal read. This cache
      // subscription survives dialog close and component remount; cached null,
      // manual cache updates and failed reads cannot unlock another delete.
      const mutations = client.getMutationCache()
      let checking = false
      const unsubscribe = client.getQueryCache().subscribe((event) => {
        if (
          event.type !== 'updated' ||
          event.query.queryKey[0] !== 'removal' ||
          event.query.queryKey[1] !== claw.name
        )
          return
        if (event.action.type === 'fetch') checking = true
        if (event.action.type === 'error') checking = false
        if (event.action.type !== 'success' || event.action.manual || !checking)
          return
        checking = false
        if (event.action.data === null) {
          for (const mutation of mutations.findAll({
            mutationKey: ['delete-box', claw.name],
            status: 'error',
          })) {
            if (mutation.state.error?.message === WRITE_OUTCOME_UNKNOWN)
              mutations.remove(mutation)
          }
          unsubscribe()
        }
      })
    },
    onSuccess: () => {
      toast.success(
        `${claw.label} will be deleted. Its bill stops now and its backups stay 30 days.`
      )
      void client.invalidateQueries({ queryKey: ['removal', claw.name] })
    },
  })
}

// Delete box (5 Nov 2026: a retype confirm like a GitHub repository
// delete, and the delete stops the box's bill). Only the account Owner sees
// it. The red button works only when the typed text is the box ID.
export function DeleteBox({
  claw,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  claw: Claw
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (e: Event) => void
}) {
  const [typed, setTyped] = useState('')
  const del = useDeleteBox(claw)
  const deletes = useMutationState({
    filters: { mutationKey: ['delete-box', claw.name] },
  })
  const unknown = deletes.some(
    (m) => m.error?.message === WRITE_OUTCOME_UNKNOWN
  )
  const busy = deletes.some(
    (m) => m.status === 'pending' || m.status === 'success'
  )
  const signIn = del.error?.message === SIGN_IN_AGAIN
  const match = typed === claw.name
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setTyped('')
          if (!unknown && !busy) del.reset()
        }
        onOpenChange(next)
      }}
    >
      <DialogContent
        className='sm:max-w-md'
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Delete {claw.label}</DialogTitle>
          <DialogDescription>
            This removes the box and stops its bill now.
          </DialogDescription>
        </DialogHeader>
        <div className='grid gap-3 text-sm'>
          <div>
            <p className='font-medium'>What goes</p>
            <p className='text-muted-foreground'>
              The box, its agent and the chat history on the box. Nobody can
              open {claw.url.replace(/^https:\/\//, '').replace(/\/$/, '')}{' '}
              after the delete.
            </p>
          </div>
          <div>
            <p className='font-medium'>What stays</p>
            <p className='text-muted-foreground'>
              The box's backups, for 30 days. We take a last backup first.
              Contact support in that time to bring the box back.
            </p>
          </div>
          <p className='text-muted-foreground'>
            The current month is not refunded.
          </p>
          <div className='grid gap-1.5'>
            <Label htmlFor={`delete-${claw.name}`}>
              Type <span className='font-mono'>{claw.name}</span> to confirm
            </Label>
            <Input
              id={`delete-${claw.name}`}
              autoComplete='off'
              spellCheck={false}
              className='font-mono'
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </div>
          {(unknown ||
            (del.error && del.error.message !== WRITE_OUTCOME_UNKNOWN)) &&
            !signIn && (
              <p role='alert' className='text-destructive'>
                {unknown ? WRITE_OUTCOME_UNKNOWN : del.error?.message}
              </p>
            )}
          {signIn && (
            <p role='alert'>
              To delete a box, sign in again first.{' '}
              <a
                className='underline'
                href={freshHref(window.location.pathname)}
              >
                Sign in again
              </a>
              , then open this dialog again.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            variant='destructive'
            disabled={!match || busy || unknown}
            onClick={() => {
              if (!match || busy || unknown) return
              del.mutate(undefined, { onSuccess: () => onOpenChange(false) })
            }}
          >
            Delete this box
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
