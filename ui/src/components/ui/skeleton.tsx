import { cn } from '@/lib/utils'

function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='skeleton'
      className={cn('rounded-md bg-foreground/10', className)}
      {...props}
    />
  )
}

export { Skeleton }

export function LoadingValue({ label = 'Loading' }: { label?: string }) {
  return (
    <span
      role='status'
      className='inline-block h-3 w-20 rounded bg-foreground/10 align-middle'
      data-slot='skeleton'
    >
      <span className='sr-only'>{label}</span>
    </span>
  )
}

export function LoadingItems({
  label,
  layout = 'rows',
  count = 3,
}: {
  label: string
  layout?: 'rows' | 'billing' | 'spend' | 'tools' | 'rail'
  count?: number
}) {
  const rail = layout === 'rail'
  const cards = layout === 'billing' || layout === 'spend'
  return (
    <div role='status' className='w-full space-y-5 py-1'>
      <span className='sr-only'>{label}</span>
      <div
        aria-hidden
        className={cn(
          'grid gap-3',
          layout === 'billing' && '@lg/content:grid-cols-2',
          layout === 'spend' && '@lg/content:grid-cols-3',
          layout === 'tools' && 'md:grid-cols-2',
          rail && 'px-3 pt-5'
        )}
      >
        {Array.from({ length: count }, (_, i) => (
          <div
            key={i}
            className={cn(
              'flex items-center gap-3',
              !rail && 'rounded-xl bg-card p-4',
              layout === 'billing' && 'h-40',
              layout === 'tools' && 'rounded-3xl'
            )}
          >
            {!cards && (
              <Skeleton className={rail ? 'size-5' : 'size-9 rounded-full'} />
            )}
            <div className='flex-1 space-y-3'>
              <Skeleton className={cn('h-3', i % 2 ? 'w-1/2' : 'w-1/3')} />
              {!rail && (
                <Skeleton className={cards ? 'h-6 w-2/5' : 'h-3 w-2/3'} />
              )}
              {layout === 'billing' && <Skeleton className='mt-6 h-3 w-full' />}
            </div>
          </div>
        ))}
      </div>
      {layout === 'spend' && (
        <>
          <Skeleton className='h-5 w-32' />
          <Skeleton className='h-64 w-full rounded-xl' />
        </>
      )}
    </div>
  )
}
