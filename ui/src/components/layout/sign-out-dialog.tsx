import { useState } from 'react'
import { LogOut } from 'lucide-react'
import { signOutUrl } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

// Log out asks here, on the console, in the centre with the page dimmed
// behind it (25 Nov 2026). Cancel, the X, Escape or a click outside
// close it, for a click by mistake. Log out then ends every sign-in from the
// Worker (worker/sign-out.ts): no Keycloak or Cloudflare page asks again.
export function SignOutDialog({
  open,
  onOpenChange,
  who,
  go = (url) => window.location.assign(url),
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  who: string
  go?: (url: string) => void
}) {
  const [leaving, setLeaving] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(o) => !leaving && onOpenChange(o)}>
      <DialogContent className='sm:max-w-sm'>
        <DialogHeader>
          <DialogTitle>Log out?</DialogTitle>
          <DialogDescription>
            {who ? (
              <>
                You are signed in as{' '}
                <span className='font-medium text-foreground'>{who}</span>. Log
                out ends your sign-in on this browser.
              </>
            ) : (
              'Log out ends your sign-in on this browser.'
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant='outline' disabled={leaving}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            disabled={leaving}
            onClick={() => {
              setLeaving(true)
              go(signOutUrl)
            }}
          >
            <LogOut />
            {leaving ? 'Logging out…' : 'Log out'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
