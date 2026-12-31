import { type ReactNode, useId } from 'react'
import { CheckIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function PurchaseSteps({ step }: { step: number }) {
  return (
    <ol className='flex items-center gap-3 text-sm text-muted-foreground'>
      {['Name', 'Plan', 'Pay'].map((label, i) => (
        <li
          key={label}
          aria-current={i === step ? 'step' : undefined}
          className='flex items-center gap-3 aria-[current=step]:font-semibold aria-[current=step]:text-foreground'
        >
          {i > 0 && <span className='h-px w-8 bg-border' />}
          {label}
        </li>
      ))}
    </ol>
  )
}
export function AgentCard({
  agentName,
  setAgentName,
  disabled,
  children,
}: {
  agentName: string
  setAgentName: (name: string) => void
  disabled?: boolean
  children?: ReactNode
}) {
  const id = useId()
  return (
    <div className='space-y-5 rounded-xl border bg-card p-5'>
      <div className='flex items-center gap-4'>
        <img src='/lobsterdex/actual.svg' className='size-14' alt='' />
        <div className='min-w-0'>
          <h2 className='truncate font-semibold'>
            {agentName.trim() || 'Default agent'}
          </h2>
          <p className='text-xs text-muted-foreground'>OpenClaw</p>
        </div>
      </div>
      {children}{' '}
      <div className='flex flex-col gap-2'>
        <Label htmlFor={id}>Agent name (optional)</Label>
        <Input
          id={id}
          value={agentName}
          disabled={disabled}
          maxLength={40}
          aria-describedby={id + '-hint'}
          onChange={(e) => setAgentName(e.target.value)}
        />
        <p id={id + '-hint'} className='text-xs text-muted-foreground'>
          Leave blank to get an OpenClaw-themed name.
        </p>
      </div>
    </div>
  )
}
export function StartingPoint({
  disabled = false,
  onNext,
}: {
  disabled?: boolean
  onNext?: () => void
}) {
  return (
    <div className='space-y-4'>
      <h2 className='text-lg font-medium'>Choose a starting point</h2>
      <div className='rounded-xl border border-primary bg-primary/5 p-5'>
        <div className='flex items-center justify-between font-medium'>
          Default agent
          <CheckIcon className='size-4 text-primary' />
        </div>
        <p className='mt-1 text-sm text-muted-foreground'>
          Start with the standard OpenClaw setup.
        </p>
      </div>

      <div className='flex justify-end'>
        <Button
          type={onNext ? 'button' : 'submit'}
          onClick={onNext}
          disabled={disabled}
        >
          Choose a plan
        </Button>
      </div>
    </div>
  )
}
