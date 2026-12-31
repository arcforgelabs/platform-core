import { useState } from 'react'
import { demo } from '@/lib/api'
import { cn } from '@/lib/utils'
import { usePhoneHeader } from '@/hooks/use-mobile'
import { Badge } from '@/components/ui/badge'
import { LoadingItems } from '@/components/ui/skeleton'
import { Header } from '@/components/layout/header'
import { HeaderActionsSlot } from '@/components/layout/header-actions'
import { Main } from '@/components/layout/main'
import { useSectionHeading } from '@/components/layout/section-panel'

type PageProps = {
  title: string
  pageHeading?: boolean
  fluid?: boolean
  contentClassName?: string
  wide?: boolean
  narrow?: boolean
  hideHeading?: boolean
  plainHeader?: boolean
  mobileTitle?: string
  titleContext?: React.ReactNode
  description?: React.ReactNode
  toolbar?: React.ReactNode
  actions?: React.ReactNode
  phoneAction?: boolean
  children: React.ReactNode
}

export function Page({
  title,
  pageHeading,
  fluid,
  contentClassName,
  wide,
  narrow,
  hideHeading,
  plainHeader,
  mobileTitle,
  titleContext,
  description,
  toolbar,
  actions,
  phoneAction,
  children,
}: PageProps) {
  const heading = useSectionHeading(title)
  const phone = usePhoneHeader()
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  return (
    <>
      {/* The account menu and theme live in the sidebar, once. */}
      <Header title={mobileTitle ?? title} actionsRef={setSlot}>
        {phoneAction ? actions : null}
      </Header>
      <Main
        fluid={fluid || wide}
        className={
          hideHeading && !plainHeader
            ? 'bg-[radial-gradient(ellipse_90%_240px_at_18%_0%,rgba(86,187,214,0.29),transparent)]'
            : undefined
        }
      >
        {/* A content page: title and content in one centred column, as the
            Blacksmith console's Usage & Billing. A page that is not
            connected yet: the title stays at the top left and the art sits
            in the middle (24 Nov 2026). */}
        <div
          className={cn(
            !fluid && 'mx-auto w-full max-w-5xl',
            wide && 'max-w-[86rem]',
            narrow && 'max-w-[840px]',
            contentClassName
          )}
        >
          <HeaderActionsSlot value={slot}>
            <div
              className={cn(
                'mb-6 flex flex-wrap justify-between gap-4',
                pageHeading && 'mx-auto mb-7 w-full max-w-[1080px] px-3 pt-2',
                !pageHeading &&
                  heading === 'sr-only' &&
                  !actions &&
                  !toolbar &&
                  !titleContext &&
                  !description &&
                  !demo &&
                  'sr-only',
                (hideHeading || (phone && phoneAction)) && 'sr-only',
                toolbar ? 'items-center' : 'items-end'
              )}
            >
              <div className={cn('min-w-0', toolbar && phone && 'sr-only')}>
                <div className='flex items-center gap-2'>
                  {/* Phones show the title in the header; it stays for screen readers. */}
                  <h1
                    className={cn(
                      'console-page-title text-strong',
                      (phone || (!pageHeading && heading === 'sr-only')) &&
                        'sr-only'
                    )}
                  >
                    {title}
                  </h1>
                  {titleContext}
                  {demo && <Badge variant='outline'>Demo data</Badge>}
                </div>
                {description && (
                  <p className='text-muted-foreground max-md:text-sm'>
                    {description}
                  </p>
                )}
              </div>
              {toolbar && <div className='min-w-0 flex-1'>{toolbar}</div>}
              {!hideHeading && actions && !(phone && phoneAction) && (
                <div className='flex gap-2'>{actions}</div>
              )}
            </div>
            {children}
          </HeaderActionsSlot>
        </div>
      </Main>
    </>
  )
}

type QueryViewProps<T> = {
  query: { data: T | undefined; isPending: boolean; error: Error | null }
  what: string
  children: (data: T) => React.ReactNode
}

// Shows the loading, not-connected and error states that every page shares.
export function QueryView<T>({ query, what, children }: QueryViewProps<T>) {
  if (query.isPending)
    return (
      <LoadingItems
        label={'Loading ' + what}
        layout={what === 'The agent list' ? 'tools' : 'rows'}
      />
    )
  if (query.error || query.data === undefined)
    return (
      <p role='alert' className='text-destructive'>
        {what} did not load. Reload the page to try again.
      </p>
    )
  return <>{children(query.data)}</>
}
