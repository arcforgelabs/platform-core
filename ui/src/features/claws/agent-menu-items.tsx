import { Star } from 'lucide-react'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'

const agentMenuProps = {
  className:
    'w-56 max-w-[calc(100vw-1.5rem)] rounded-xl p-1.5 shadow-xl [&_[role=menuitem]]:min-h-10 [&_[role=menuitem]]:gap-3 [&_[role=menuitem]]:rounded-lg [&_[role=menuitem]]:px-3 [&_[role=menuitem]]:text-sm',
  sideOffset: 6,
  collisionPadding: 12,
  align: 'end',
} as const

export function AgentMenuContent(
  props: React.ComponentProps<typeof DropdownMenuContent>
) {
  return <DropdownMenuContent {...agentMenuProps} {...props} />
}

export function AgentMenuItems({
  pin,
  pinned,
  pending,
  more,
}: {
  pin?: () => void
  pinned: boolean
  pending?: boolean
  more?: boolean
}) {
  return (
    <>
      {pin && (
        <>
          <DropdownMenuItem disabled={pinned || pending} onSelect={pin}>
            <Star
              className={pinned ? 'fill-primary text-primary' : undefined}
            />
            {pinned ? 'Primary agent' : 'Set as primary'}
          </DropdownMenuItem>
          {more && <DropdownMenuSeparator className='mx-2 my-1' />}
        </>
      )}
    </>
  )
}
