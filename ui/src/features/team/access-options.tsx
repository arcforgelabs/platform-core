import { cn } from '@/lib/utils'
import type { Agent } from '../gateways/system-access'
import { AgentGroup } from '../gateways/system-agents'

const choices = [
  ['none', 'None', 'No access to this computer.'],
  ['operate', 'Operator', 'Can use agents without managing them.'],
  ['administer', 'Admin', 'Can use and manage agents.'],
] as const
type Access = (typeof choices)[number][0]
export function AccessOptions({
  agents,
  label,
  value,
  disabled,
  admin,
  blocked,
  choose,
}: {
  agents: Agent[]
  label: string
  value: string
  disabled: boolean
  admin: boolean
  blocked: boolean
  choose: (level: Access) => void
}) {
  const selected = choices.find(([key]) => key === value)
  return (
    <div
      role='group'
      aria-label={label + ' access'}
      className={cn(
        'mb-2 min-w-0 space-y-3 rounded-2xl border bg-background/50 p-3 text-sm',
        disabled && 'opacity-60'
      )}
    >
      <div className='flex min-w-0 items-center gap-2 font-medium'>
        {agents.length > 0 && <AgentGroup agents={agents} />}
        <span className='min-w-0 wrap-anywhere'>{label}</span>
      </div>
      {agents.length > 1 && (
        <p className='text-xs text-muted-foreground'>
          These agents share one computer and access level.
        </p>
      )}
      <div className='grid grid-cols-3 rounded-xl bg-muted/70 p-1'>
        {choices.map(([level, name]) => {
          const active = level === value
          const locked =
            (admin && level === 'operate') ||
            (blocked && !admin && level === 'administer')
          return (
            <button
              type='button'
              key={level}
              aria-label={name}
              aria-pressed={active}
              disabled={disabled || locked}
              onClick={() => choose(level)}
              className={cn(
                'flex items-center rounded-lg text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                'h-9 justify-center font-medium',
                active
                  ? 'bg-primary/10 text-primary ring-1 ring-primary/40'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {name}
            </button>
          )
        })}
      </div>
      <p className='text-xs text-muted-foreground'>
        {selected?.[2] ?? 'Select a level to replace inherited access.'}
      </p>
    </div>
  )
}
