import { useRef, useState } from 'react'
import { type Claw } from '@/lib/api'
import { cn } from '@/lib/utils'

// Rename edits the name in place. Enter or leaving the field saves, Escape
// cancels. Keyboard actions return focus to the card's menu.
export function AgentNameInput({
  claw,
  onFinish,
  className,
}: {
  claw: Claw
  onFinish: (label: string | undefined, restoreFocus: boolean) => void
  className?: string
}) {
  const [draft, setDraft] = useState(claw.nameUpdate?.target ?? claw.label)
  // Enter, Escape and blur can all end one edit; only the first counts, so
  // Escape never saves and Enter never saves twice.
  const done = useRef(false)
  const finish = (label: string | undefined, restoreFocus: boolean) => {
    if (done.current) return
    done.current = true
    onFinish(label, restoreFocus)
  }

  return (
    <input
      autoFocus
      aria-label={`Name of ${claw.label}`}
      value={draft}
      maxLength={60}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(draft, false)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') finish(draft, true)
        if (e.key === 'Escape') finish(undefined, true)
      }}
      className={cn(
        'relative z-[2] min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 py-0.5 leading-tight font-normal text-strong outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className
      )}
    />
  )
}
