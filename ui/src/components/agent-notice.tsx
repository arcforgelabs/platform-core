import { agentNotice } from '@/lib/agent-status'
import { type Claw } from '@/lib/api'
import {
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export function AgentNoticeContent({ agent }: { agent: Claw }) {
  const reason = agentNotice(agent)
  return (
    <DialogContent className='sm:max-w-sm'>
      <DialogHeader>
        <p className='text-xs text-muted-foreground'>Inbox · {agent.label}</p>
        <DialogTitle>{reason}</DialogTitle>
        <DialogDescription>
          {reason === 'Gateway offline' &&
            'The gateway is offline. Check that it is running and connected to the network.'}
          {reason === 'Connection lost' &&
            'The agent has stopped sending updates.'}
          {reason === 'Status unknown' &&
            'The agent has not reported its status yet.'}
          {agent.connection &&
            agent.connection !== 'connected' &&
            ' Settings are read-only until the agent sends an update.'}
          {agent.nameUpdate?.state === 'failed' && (
            <>
              {' '}
              The name “{agent.nameUpdate.target}” could not be saved. Try
              renaming the agent again.
            </>
          )}
        </DialogDescription>
      </DialogHeader>
      {agent.version && (
        <p className='text-xs text-muted-foreground'>Version {agent.version}</p>
      )}
    </DialogContent>
  )
}
