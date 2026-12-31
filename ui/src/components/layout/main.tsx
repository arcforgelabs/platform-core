import { cn } from '@/lib/utils'
import { SectionTabs } from './section-sidebar'

type MainProps = React.HTMLAttributes<HTMLElement> & {
  fixed?: boolean
  fluid?: boolean
  ref?: React.Ref<HTMLElement>
}

export function Main({
  fixed,
  className,
  fluid,
  children,
  ...props
}: MainProps) {
  return (
    <main
      data-layout={fixed ? 'fixed' : 'auto'}
      className={cn(
        // Phones: the upstream 12px gutter.
        'px-3 pt-1 pb-4 md:px-4 md:pt-4 md:pb-6',

        // If layout is fixed, make the main container flex and grow
        fixed && 'flex grow flex-col overflow-hidden',

        // If layout is not fluid, set the max-width
        !fluid &&
          '@7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl',
        className
      )}
      {...props}
    >
      {/* Phones: a section's pages as tabs (desktop: the second sidebar). */}
      <SectionTabs />
      {children}
    </main>
  )
}
