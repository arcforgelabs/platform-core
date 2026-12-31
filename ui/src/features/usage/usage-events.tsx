import { useRef, useState } from 'react'
import { format, parseISO } from 'date-fns'
import {
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  ListFilter,
} from 'lucide-react'
import { money } from '@/lib/format'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { PeriodPicker, type PickerProps } from './period-picker'

type Charge = {
  date: string
  dayPending: boolean
  product: string
  type: string
  cost: number
  units?: number | null
}
function Choices({
  title,
  value,
  items,
  change,
}: {
  title: string
  value: string
  items: string[]
  change: (v: string) => void
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {title}
        <span className='ms-auto ps-5 text-muted-foreground'>{value}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup value={value} onValueChange={change}>
          {items.map((x) => (
            <DropdownMenuRadioItem key={x} value={x}>
              {x}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
const compact = new Intl.NumberFormat('en-AU', {
  notation: 'compact',
  maximumFractionDigits: 1,
})
export function UsageEvents({
  events,
  product,
  onProduct,
  products,
  type,
  setType,
  ...picker
}: PickerProps & {
  type: string
  setType: (v: string) => void
  events: Charge[]
  product: string
  products: string[]
  onProduct: (s: string) => void
}) {
  const visible = events.filter(
    (e) =>
      (product === 'All products' || e.product === product) &&
      (type === 'All usage types' || type === e.type)
  )
  const section = useRef<HTMLElement>(null)
  const [size, setSize] = useState(20)
  const query = JSON.stringify([picker.value, product, type])
  const [position, setPosition] = useState({ query, page: 1 })
  if (position.query !== query) setPosition({ query, page: 1 })
  const pages = Math.max(1, Math.ceil(visible.length / size))
  const page = Math.min(position.page, pages)
  const rows = visible.slice((page - 1) * size, page * size)
  function goTo(next: number) {
    setPosition({ query, page: next })
    section.current?.scrollIntoView({ block: 'start' })
  }
  const csv = [
    'Date (UTC),Product,Usage type,Quantity,Tokens,Cost (AUD),Day includes pending charges',
    ...visible.map((e) =>
      [
        e.date,
        e.product,
        e.type,
        e.type === 'Tokens' ? '' : e.units,
        e.type === 'Tokens' ? e.units : '',
        (e.cost / 100).toFixed(Number.isInteger(e.cost) ? 2 : 8),
        e.dayPending ? 'Yes' : 'No',
      ].join(',')
    ),
  ].join('\r\n')
  return (
    <section ref={section} className='mt-5 min-w-0 space-y-4'>
      <h2 className='px-3 text-lg font-medium'>Usage events</h2>
      <div className='flex flex-wrap items-center gap-2 sm:px-3'>
        <PeriodPicker label='Event date range' {...picker} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant='outline'
              size='icon'
              aria-label='Filter usage events'
              className='size-8 rounded-full bg-transparent aria-pressed:bg-muted'
              aria-pressed={
                product !== 'All products' || type !== 'All usage types'
              }
            >
              <ListFilter />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='start'>
            <Choices
              title='Product'
              value={product}
              items={['All products', ...products]}
              change={onProduct}
            />
            <Choices
              title='Usage type'
              value={type}
              items={[
                'All usage types',
                ...new Set(events.map((e) => e.type).filter(Boolean)),
              ]}
              change={setType}
            />
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant='outline'
              size='icon'
              aria-label='Usage event options'
              className='ms-auto size-8 rounded-full bg-transparent'
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' className='w-52'>
            {visible.length ? (
              <DropdownMenuItem asChild>
                <a
                  download='usage.csv'
                  href={
                    'data:text/csv;charset=utf-8,' + encodeURIComponent(csv)
                  }
                >
                  Export CSV
                  <ArrowUpRight className='ms-auto' />
                </a>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem disabled>Export CSV</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className='overflow-x-auto'>
        <table
          className='w-full text-left text-sm whitespace-nowrap tabular-nums [&_td]:px-3 [&_th]:px-3 [&_th]:py-3 [&_th]:font-medium'
          aria-label='Usage events'
        >
          <thead className='text-xs text-muted-foreground'>
            <tr>
              <th>Date (UTC)</th>
              <th>Product</th>
              <th>Usage type</th>
              <th className='text-right'>Quantity</th>
              <th className='text-right'>Tokens</th>
              <th className='text-right'>Cost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e, index) => (
              <tr
                key={e.date + e.product + e.type}
                className='h-14 border-t hover:bg-muted/30'
              >
                <td>
                  {format(parseISO(e.date), 'd MMM yyyy')}
                  {e.dayPending && rows[index - 1]?.date !== e.date && (
                    <span className='ms-2 text-xs text-muted-foreground'>
                      (day pending)
                    </span>
                  )}
                </td>
                <td>{e.product}</td>
                <td>{e.type || '-'}</td>
                <td className='text-right'>
                  {e.type !== 'Tokens' && e.units != null
                    ? e.units.toLocaleString('en-AU', {
                        maximumFractionDigits: 8,
                      }) + (e.type === 'Cloud hosting' ? ' h' : '')
                    : '-'}
                </td>
                <td className='text-right'>
                  {e.type === 'Tokens' && e.units != null ? (
                    <span
                      className='underline decoration-dotted underline-offset-4'
                      title={e.units.toLocaleString('en-AU')}
                    >
                      {compact.format(e.units)}
                    </span>
                  ) : (
                    '-'
                  )}
                </td>
                <td className='text-right'>
                  {money(e.cost / 100, 'AUD', true)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {visible.length > 0 && (
        <nav
          aria-label='Pagination'
          className='mt-0 flex items-center justify-between border-t py-2 text-xs tabular-nums sm:px-3'
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant='ghost' size='sm' className='-ms-2 text-xs'>
                Displaying {size}
                <ChevronDown className='size-3 text-muted-foreground' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start'>
              <DropdownMenuRadioGroup
                value={String(size)}
                onValueChange={(v) => {
                  setSize(Number(v))
                  goTo(1)
                }}
              >
                {[10, 20, 50, 100].map((n) => (
                  <DropdownMenuRadioItem key={n} value={String(n)}>
                    {n}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className='flex items-center gap-1'>
            <span aria-live='polite' className='me-2'>
              Page {page}
            </span>
            <Button
              variant='ghost'
              size='icon'
              className='size-8'
              aria-label='Previous page'
              disabled={page === 1}
              onClick={() => goTo(page - 1)}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant='ghost'
              size='icon'
              className='size-8'
              aria-label='Next page'
              disabled={page === pages}
              onClick={() => goTo(page + 1)}
            >
              <ChevronRight />
            </Button>
          </div>
        </nav>
      )}
      {!visible.length && (
        <p
          role='status'
          className='p-4 text-center text-sm text-muted-foreground'
        >
          No usage events match these filters.
        </p>
      )}
    </section>
  )
}
