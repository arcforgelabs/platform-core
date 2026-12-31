import { useState, useRef } from 'react'
import { Pencil } from 'lucide-react'
import { type Claw, useMe } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { AgentNameInput } from './agent-name'
import { useRename } from './use-agent-rename'

export function ProfileName({ claw }: { claw: Claw }) {
  const [editing, edit] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const rename = useRename(claw)
  const allowed = useMe().data?.accounts?.some(
    (a) => a.id === claw.account && (a.role === 'owner' || a.role === 'admin')
  )
  if (editing)
    return (
      <AgentNameInput
        claw={claw}
        className='h-9 w-full'
        onFinish={(value, restore) => {
          edit(false)
          if (
            value !== undefined &&
            (value.trim() !== claw.label || claw.nameUpdate)
          )
            rename.mutate(value)
          if (restore) requestAnimationFrame(() => ref.current?.focus())
        }}
      />
    )
  return (
    <>
      <div className='flex max-w-full items-center gap-1'>
        <h2 className='min-w-0 text-xl font-semibold tracking-tight wrap-anywhere'>
          {claw.label}
        </h2>
        {allowed && (
          <Button
            ref={ref}
            variant='ghost'
            size='icon'
            className='size-7 shrink-0 rounded-full text-muted-foreground'
            aria-label='Rename'
            title={
              claw.connection && claw.connection !== 'connected'
                ? 'Reconnect to rename'
                : 'Rename'
            }
            aria-disabled={rename.isPending}
            disabled={!!claw.connection && claw.connection !== 'connected'}
            onClick={() => {
              if (!rename.isPending) edit(true)
            }}
          >
            <Pencil className='size-3.5' />
          </Button>
        )}
      </div>
      {claw.nameUpdate?.state === 'pending' && (
        <span
          role='status'
          className='text-xs wrap-anywhere text-muted-foreground'
        >
          Waiting for “{claw.nameUpdate.target}”
        </span>
      )}
    </>
  )
}
