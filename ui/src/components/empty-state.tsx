import { cn } from '@/lib/utils'
import { PixelIcon } from '@/components/pixel-icon'
import { type SPRITES } from '@/components/pixel-sprites'

export function EmptyState({
  item,
  title,
  children,
  shape = 'rows',
  className,
}: {
  item?: keyof typeof SPRITES
  title: string
  children?: React.ReactNode
  // What the page shows here when it has data.
  shape?: 'cards' | 'rows'
  className?: string
}) {
  return (
    <div className={cn('relative', className)}>
      {shape === 'cards' ? <GhostCards /> : <GhostRows />}
      <div className='absolute inset-0 grid place-items-center px-6'>
        <div className='flex flex-col items-center gap-3 rounded-lg bg-background/85 px-8 py-6 text-center shadow-[0_0_40px_24px_var(--background)] backdrop-blur-sm'>
          {shape === 'cards' ? (
            <img src='/lobsterdex/crimson.svg' className='size-16' alt='' />
          ) : (
            <PixelIcon
              name={item ?? title}
              item={item}
              bare
              className='size-14 text-primary'
            />
          )}
          <div className='space-y-1'>
            <p className='font-medium text-strong'>{title}</p>
            {children && (
              <p className='text-sm text-muted-foreground'>{children}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

const ghosts = ['blue', 'bee', 'aurora', 'banana'] as const

function GhostCards() {
  return (
    <div
      aria-hidden
      className='grid gap-4 [mask-image:linear-gradient(to_bottom,black_30%,transparent)] sm:grid-cols-2 xl:grid-cols-4'
    >
      {ghosts.map((item) => (
        <div
          key={item}
          className='rounded-lg bg-foreground/[0.03] max-sm:[&:nth-child(n+2)]:hidden sm:max-xl:[&:nth-child(n+3)]:hidden'
        >
          <div className='grid h-36 place-items-center'>
            <img
              src={'/lobsterdex/' + item + '.svg'}
              className='size-14 opacity-25'
              alt=''
            />
          </div>
          <div className='space-y-2 p-4'>
            <div className='h-3 w-2/3 rounded-full bg-foreground/8' />
            <div className='h-2.5 w-1/3 rounded-full bg-foreground/5' />
          </div>
        </div>
      ))}
    </div>
  )
}

const widths = ['w-2/5', 'w-1/3', 'w-1/2', 'w-1/4']

function GhostRows() {
  return (
    <div
      aria-hidden
      className='space-y-2 [mask-image:linear-gradient(to_bottom,black_30%,transparent)]'
    >
      {widths.map((w, i) => (
        <div
          key={i}
          className='flex h-12 items-center gap-4 rounded-lg bg-foreground/[0.03] px-4'
        >
          <div className={cn('h-3 rounded-full bg-foreground/8', w)} />
          <div className='ms-auto h-2.5 w-16 rounded-full bg-foreground/5' />
          <div className='h-2.5 w-10 rounded-full bg-foreground/5' />
        </div>
      ))}
    </div>
  )
}
