import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { type Claw, demo, sendJson } from '@/lib/api'
import type { BoxSize } from '@/lib/console-api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

// A$ with cents only when there are cents.
const aud = (v: number) =>
  'A$' +
  v.toLocaleString('en-AU', {
    minimumFractionDigits: Number.isInteger(v) ? 0 : 2,
    maximumFractionDigits: 2,
  })

// The plan's hardware, from its catalogue name (catalogue/boxes.json plan).
const HARDWARE: Record<string, string> = {
  'team-plus': '4 CPUs, 16 GB memory, 240 GB disk',
  'team-max': '4 CPUs, 32 GB memory, 240 GB disk',
}

// Resize box (platform#814): the account Owner grows a Team box to a bigger
// size, up only (Vultr resizes up only). The order runner moves the bill to
// the new price, charges the rest of this month now, and resizes the box in
// place. The box restarts once.
export function ResizeBox({
  claw,
  sizes,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  claw: Claw
  sizes: BoxSize[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (e: Event) => void
}) {
  const [picked, setPicked] = useState('')
  const client = useQueryClient()
  const sku = picked || (sizes.length === 1 ? sizes[0].sku : '')
  const grow = useMutation({
    mutationFn: async () => {
      if (demo) return
      await sendJson(
        'POST',
        `/api/claws/${encodeURIComponent(claw.name)}/resize`,
        { sku }
      )
    },
    onSuccess: () => {
      toast.success(
        `${claw.label} will grow in the next few minutes. It restarts once.`
      )
      void client.invalidateQueries({ queryKey: ['resize', claw.name] })
      onOpenChange(false)
    },
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setPicked('')
          grow.reset()
        }
        onOpenChange(next)
      }}
    >
      <DialogContent
        className='sm:max-w-md'
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Resize {claw.label}</DialogTitle>
          <DialogDescription>
            Give this box more power. The agent, its chats and its files stay.
          </DialogDescription>
        </DialogHeader>
        <fieldset className='grid gap-2 text-sm'>
          <legend className='sr-only'>New size</legend>
          {sizes.map((s) => (
            <label
              key={s.sku}
              className='flex cursor-pointer items-start justify-between gap-3 rounded-lg border p-3 has-[:checked]:border-primary'
            >
              <span className='grid gap-0.5'>
                <span className='font-medium'>{s.label}</span>
                <span className='text-muted-foreground'>
                  {HARDWARE[s.sku] ?? 'A bigger size'}
                </span>
                <span>
                  {aud(s.price_aud_month)}
                  <span className='text-muted-foreground'>/mo + GST</span>
                </span>
              </span>
              <input
                type='radio'
                name={`size-${claw.name}`}
                value={s.sku}
                checked={sku === s.sku}
                onChange={() => setPicked(s.sku)}
                className='mt-1 accent-primary'
              />
            </label>
          ))}
        </fieldset>
        <div className='grid gap-1 text-sm text-muted-foreground'>
          <p>
            The new price starts today. We charge the rest of this month now,
            less what you paid for the old size.
          </p>
          <p>The box restarts once, for a few minutes.</p>
          <p>A box cannot go back to a smaller size.</p>
        </div>
        {grow.error && (
          <p role='alert' className='text-sm text-destructive'>
            {grow.error.message}
          </p>
        )}
        <DialogFooter>
          <Button
            disabled={!sku || grow.isPending || grow.isSuccess}
            onClick={() => grow.mutate()}
          >
            Resize this box
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
