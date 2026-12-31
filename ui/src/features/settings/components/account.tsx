import { useEffect } from 'react'
import { toast } from 'sonner'
import {
  type MeAccount,
  useMeAccount,
  connectMeAccount,
  NeedAccountSignIn,
} from '@/lib/me-account-api'
import { Button } from '@/components/ui/button'
import { LoadingItems } from '@/components/ui/skeleton'
import { ContentSection } from './content-section'

// The parts of the person's account page that General and Security share.
// Both read the account through the Worker, as the person; a change runs on
// the Arc Forge sign-in pages and comes back to the page it started on.

export const DONE = [
  'success',
  'cancelled',
  'error',
  'other-person',
  'sign-in',
] as const
export type Done = (typeof DONE)[number]

// The result of a change on the sign-in pages (ui/worker/routes/me-account.ts).
export function validateDone(search: Record<string, unknown>): {
  done?: Done
} {
  return DONE.includes(search.done as Done) ? { done: search.done as Done } : {}
}

export const shown = {
  success: 'Saved.',
  cancelled: 'Nothing was changed.',
  error: 'That did not work. Try again.',
  'other-person':
    'That sign-in was another person. To use another account, sign out first.',
}

export function when(ms: number | null): string {
  if (!ms) return ''
  return new Date(ms).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function Row({
  title,
  icon,
  detail,
  children,
}: {
  title: string
  icon?: React.ReactNode
  detail?: string
  children?: React.ReactNode
}) {
  return (
    <div className='flex min-h-16 flex-wrap items-center justify-between gap-3 py-3 text-sm'>
      {icon && (
        <span className='grid size-9 shrink-0 place-items-center rounded-xl border bg-background/50 text-muted-foreground [&_svg]:size-4'>
          {icon}
        </span>
      )}
      <div className='min-w-0 flex-1 basis-40 wrap-anywhere'>
        <p className='text-sm font-medium text-strong'>{title}</p>
        {detail && (
          <p className='mt-1 text-[13px] text-muted-foreground'>{detail}</p>
        )}
      </div>
      <div className='ms-auto flex flex-wrap items-center gap-2'>
        {children}
      </div>
    </div>
  )
}

export function Go({
  href,
  children,
  variant = 'outline',
}: {
  href: string
  children: React.ReactNode
  variant?: 'outline' | 'destructive'
}) {
  return (
    <Button asChild size='sm' variant={variant}>
      <a href={href}>{children}</a>
    </Button>
  )
}

export function Part({
  title,
  desc,
  children,
}: {
  title: string
  desc?: string
  children: React.ReactNode
}) {
  return (
    <section className='overflow-hidden rounded-2xl border bg-card px-5 pb-1'>
      <div className='border-b py-4'>
        <h2 className='font-semibold tracking-tight text-strong'>{title}</h2>
        {desc && (
          <p className='mt-1 text-[13px] text-muted-foreground'>{desc}</p>
        )}
      </div>
      <div className='divide-y'>{children}</div>
    </section>
  )
}

// One account page: the result of the last change, then the account, or
// what to do when it cannot be read.
export function AccountPage({
  title,
  description,
  done,
  clearDone,
  children,
}: {
  title: string
  description: string
  done?: Done
  clearDone?: () => void
  children: (a: MeAccount) => React.ReactNode
}) {
  const { data, error, isError, isPending } = useMeAccount()
  const signIn = error instanceof NeedAccountSignIn

  useEffect(() => {
    if (!done) return
    if (done === 'success') toast.success(shown.success)
    else if (done === 'cancelled') toast(shown.cancelled)
    else if (done !== 'sign-in') toast.error(shown[done])
    clearDone?.()
  }, [done, clearDone])

  return (
    <ContentSection title={title} description={description}>
      {data && !isError ? (
        children(data)
      ) : signIn ? (
        <div className='space-y-3'>
          <p className='text-sm text-muted-foreground'>
            To see your account settings, confirm it is you.
          </p>
          <Button size='sm' onClick={() => connectMeAccount({ ask: true })}>
            Confirm it is you
          </Button>
        </div>
      ) : isError ? (
        <div className='space-y-3'>
          <p className='text-sm text-muted-foreground'>
            Your account settings are not available right now.
          </p>
          <Button
            variant='outline'
            size='sm'
            onClick={() => connectMeAccount()}
          >
            Try again
          </Button>
        </div>
      ) : isPending ? (
        <LoadingItems label='Loading…' />
      ) : (
        <></>
      )}
    </ContentSection>
  )
}
