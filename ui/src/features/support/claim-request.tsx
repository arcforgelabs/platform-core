import { useState } from 'react'
import { useClaimSupportRequest } from '@/lib/support-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'

export function ClaimRequest({
  account,
  accountName,
  onClaim,
}: {
  account: string
  accountName: string
  onClaim: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState('')
  const claim = useClaimSupportRequest(account)
  return (
    <Sheet
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        if (!value) {
          setCode('')
          claim.reset()
        }
      }}
    >
      <SheetTrigger asChild>
        <Button variant='outline' size='sm'>
          Link a request
        </Button>
      </SheetTrigger>
      <SheetContent className='w-full overflow-y-auto sm:max-w-md'>
        <SheetHeader>
          <SheetTitle>Link a support request</SheetTitle>
          <SheetDescription>
            Enter the code Arc Forge Support sent in your email or text
            conversation. The request will be added to {accountName}.
          </SheetDescription>
        </SheetHeader>
        <form
          className='space-y-4 px-4 pb-4'
          onSubmit={(event) => {
            event.preventDefault()
            claim.mutate(code.trim(), {
              onSuccess: ({ ticket }) => {
                setOpen(false)
                setCode('')
                onClaim(ticket.id)
              },
            })
          }}
        >
          <div className='space-y-2'>
            <Label htmlFor='support-code'>Support code</Label>
            <Input
              id='support-code'
              autoComplete='off'
              spellCheck={false}
              maxLength={64}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </div>
          {claim.error && (
            <p role='alert' className='text-sm text-destructive'>
              {claim.error.message}
            </p>
          )}
          <Button
            type='submit'
            disabled={claim.isPending || !/^[a-f0-9]{32}$/i.test(code.trim())}
          >
            {claim.isPending ? 'Linking…' : 'Link request'}
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  )
}
