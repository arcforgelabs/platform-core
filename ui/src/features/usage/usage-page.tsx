import { Link } from '@tanstack/react-router'
import { useOrganisation } from '@/components/layout/use-organisation'
import { Page } from '@/components/page'

export function UsagePage({
  children,
  description,
}: {
  children: React.ReactNode
  description: string
}) {
  const { requested } = useOrganisation()
  return (
    <Page fluid title='Usage & Billing' pageHeading description={description}>
      <div className='mx-auto w-full max-w-[1080px]'>
        <nav
          aria-label='Usage and billing'
          className='mx-3 mb-6 flex gap-6 border-b'
        >
          {(['/usage', '/billing'] as const).map((to) => (
            <Link
              key={to}
              to={to}
              search={{ account: requested }}
              className='-mb-px border-b-2 border-transparent pb-3 text-sm font-medium text-muted-foreground hover:text-foreground aria-[current=page]:border-foreground aria-[current=page]:text-foreground'
              activeOptions={{ includeSearch: false }}
            >
              {to === '/usage' ? 'Overview' : 'Billing'}
            </Link>
          ))}
        </nav>
        {children}
      </div>
    </Page>
  )
}
