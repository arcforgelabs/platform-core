import { useState } from 'react'
import { format, parseISO, subMonths } from 'date-fns'
import { CalendarDays, ChevronDown } from 'lucide-react'
import { useIsMobile } from '@/hooks/use-mobile'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@/components/ui/popover'
import { type Period, iso, utcToday, presets } from './period'

export type PickerProps = { value: Period; onChange: (p: Period) => void }
export function PeriodPicker({
  value,
  onChange,
  label,
}: PickerProps & { label: string }) {
  const mobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<Date>()
  const today = utcToday()
  const from = value.from ? parseISO(value.from) : undefined
  const to = parseISO(value.to)
  const [month, setMonth] = useState(to)
  const prefix =
    from && value.from !== value.to
      ? format(
          from,
          value.from.slice(0, 7) === value.to.slice(0, 7)
            ? 'd'
            : from.getFullYear() === to.getFullYear()
              ? 'd MMM'
              : 'd MMM yyyy'
        ) + ' \u2013 '
      : ''
  const title = from ? prefix + format(to, 'd MMM yyyy') + ' (UTC)' : 'All time'
  function choose(p: Period) {
    onChange({ from: p.from, to: p.to })
    setOpen(false)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setAnchor(undefined)
          setMonth(mobile ? to : subMonths(to, 1))
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          aria-label={label + ', ' + title}
          variant='outline'
          size='sm'
          className='h-8 rounded-full bg-transparent px-3 text-[13px]'
        >
          <CalendarDays className='size-3.5' />
          {title}
          <ChevronDown className='size-3.5 opacity-60' />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align='start'
        className='flex max-h-[var(--radix-popover-content-available-height)] w-fit max-w-[calc(100vw-1rem)] flex-col overflow-auto rounded-xl p-1 md:flex-row'
      >
        <div className='grid grid-cols-3 gap-0.5 p-1 md:flex md:flex-col md:border-r md:pr-2'>
          {presets(today).map((p) => (
            <Button
              key={p.label}
              size='sm'
              variant='ghost'
              className='h-8 justify-start px-2 text-xs aria-pressed:bg-muted md:text-sm'
              aria-pressed={value.from === p.from && value.to === p.to}
              onClick={() => choose(p)}
            >
              {p.label}
            </Button>
          ))}
        </div>
        <Calendar
          mode='range'
          numberOfMonths={mobile ? 1 : 2}
          month={month}
          onMonthChange={setMonth}
          today={today}
          endMonth={today}
          disabled={{ after: today }}
          showOutsideDays={false}
          selected={
            anchor
              ? { from: anchor, to: undefined }
              : from
                ? { from, to }
                : undefined
          }
          onSelect={(_, day) => {
            if (!anchor) setAnchor(day)
            else {
              const [a, b] = [iso(anchor), iso(day)].sort()
              choose({ from: a, to: b })
            }
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
