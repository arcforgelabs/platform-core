import { Menu } from 'lucide-react'
import { cn } from '@/lib/utils'
import { usePhoneHeader } from '@/hooks/use-mobile'
import { Button } from '@/components/ui/button'
import { useSidebar } from '@/components/ui/sidebar'

type HeaderProps = React.HTMLAttributes<HTMLElement> & {
  /** The page title. Phones show it in the header, as upstream does. */
  title?: string
  /** Receives the phone action pill, for HeaderActions. */
  actionsRef?: (node: HTMLDivElement | null) => void
}

// Phone only: the OpenClaw Control UI floating header, a round menu button,
// the page title beside it and a pill for the page action, over a fade
// instead of a bar and a line. Desktop has no top bar: the sidebar button
// sits in the sidebar head (AppTitle), as in the Blacksmith console.
export function Header({
  className,
  title,
  actionsRef,
  children,
  ...props
}: HeaderProps) {
  const { toggleSidebar } = useSidebar()
  if (!usePhoneHeader()) return null
  return (
    <header
      data-phone-header
      className={cn(
        'pointer-events-none h-[54px]',
        'sticky top-0 z-40 shrink-0',
        className
      )}
      {...props}
    >
      <div className='grid h-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 bg-[linear-gradient(var(--bg-content)_53px,transparent)] px-3 pt-1.5'>
        <div className='flex items-center'>
          <Button
            variant='outline'
            size='icon'
            data-slot='sidebar-trigger'
            onClick={toggleSidebar}
            className='pointer-events-auto size-10 rounded-full border-0 bg-[var(--bg-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
          >
            <Menu className='size-5' />
            <span className='sr-only'>Open navigation</span>
          </Button>
        </div>
        {title && (
          <span
            aria-hidden
            className='min-w-0 truncate text-start text-sm font-semibold text-strong'
          >
            {title}
          </span>
        )}
        <div
          ref={actionsRef}
          data-header-actions
          className='pointer-events-auto col-start-3 flex h-10 items-center justify-self-end rounded-full bg-[var(--bg-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)] empty:hidden'
        >
          {children}
        </div>
      </div>
    </header>
  )
}
