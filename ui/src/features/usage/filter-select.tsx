import type { ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export function FilterSelect({
  className,
  ...props
}: ComponentProps<'select'>) {
  return (
    <span className='relative inline-flex'>
      <select
        {...props}
        className={cn(
          'h-8 cursor-pointer appearance-none rounded-full border bg-background pr-8 pl-3 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
          className
        )}
      />
      <ChevronDown
        aria-hidden
        className='pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 text-muted-foreground'
      />
    </span>
  )
}
