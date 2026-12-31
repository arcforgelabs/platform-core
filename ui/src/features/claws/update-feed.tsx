import { RefreshCw } from 'lucide-react'
import { agentPress } from './agent-press'

export function UpdateButton({
  onDetails,
  name,
  near,
  indicator,
}: {
  onDetails: () => void
  name: string
  near: boolean
  indicator: React.RefObject<HTMLButtonElement | null>
}) {
  return (
    <button
      type='button'
      {...agentPress}
      ref={indicator}
      data-near={near}
      className='connection-control row-open'
      aria-label={'Updating ' + name}
      onClick={onDetails}
    >
      <RefreshCw size={16} aria-hidden />
      <span className='issue-label' aria-hidden>
        Updating
      </span>
    </button>
  )
}
