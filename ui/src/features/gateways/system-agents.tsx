import { Bot, Link2 } from 'lucide-react'
import { AgentAvatar } from '@/components/agent-avatar'
import type { Agent } from './system-access'

export function AgentGroup({ agents }: { agents: readonly Agent[] }) {
  return (
    <span
      aria-hidden
      className='inline-flex shrink-0 items-center gap-1 rounded-full bg-card px-1.5 py-1'
    >
      {agents.slice(0, 3).map((a, i) => (
        <span key={a.agentId} className='inline-flex items-center gap-1'>
          {i > 0 && (
            <Link2 aria-hidden className='size-3.5 text-muted-foreground' />
          )}
          {a.art ? (
            <AgentAvatar
              claw={a.art}
              className='size-6 rounded-full object-contain'
            />
          ) : (
            <Bot className='size-5' />
          )}
        </span>
      ))}
    </span>
  )
}

export function AgentAccessTrigger({
  groups,
  name,
  selected,
  onSelect,
}: {
  selected: boolean
  onSelect: () => void
  groups: Agent[][]
  name: string
}) {
  return (
    <button
      type='button'
      aria-expanded={selected}
      onClick={onSelect}
      className='inline-flex max-w-full cursor-pointer flex-wrap items-center gap-2 rounded-lg text-xs text-muted-foreground after:absolute after:inset-0 after:rounded-xl focus-visible:ring-2 focus-visible:ring-ring [&>span]:border [&>span]:border-border/60 [&>span]:transition-colors hover:[&>span]:bg-muted'
      aria-label={
        'Agent permissions for ' +
        name +
        (groups.length
          ? ', ' +
            groups
              .map((group) => group.map((a) => a.label).join(' + '))
              .join(', ')
          : ', no agents')
      }
    >
      {groups.length
        ? groups.map((group) => (
            <AgentGroup key={group[0].agentId} agents={group} />
          ))
        : 'None'}
    </button>
  )
}

export function ViewAgentAccess({ groups }: { groups: Agent[][] }) {
  return (
    <div className='text-sm'>
      <p className='text-xs text-muted-foreground'>Read only</p>
      {groups.length ? (
        <ul className='divide-y'>
          {groups.map((group) => (
            <li
              key={group[0].agentId}
              className='flex items-center gap-3 py-3 text-sm'
            >
              <AgentGroup agents={group} />
              <span className='min-w-0 wrap-anywhere'>
                {group.map((a) => a.label).join(' + ')}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p>No agent access</p>
      )}
    </div>
  )
}
