import {
  format,
  parseISO,
  startOfMonth,
  subDays,
  subMonths,
  addDays,
} from 'date-fns'

export type Period = { from: string; to: string }
export const iso = (d: Date) => format(d, 'yyyy-MM-dd')
// DayPicker uses local calendar dates. Anchor the labels to the UTC service day.
export const utcToday = () => parseISO(new Date().toISOString().slice(0, 10))
export function presets(today = utcToday()) {
  const to = iso(today)
  const month = startOfMonth(today)
  return [
    { label: 'Today', from: to, to },
    ...[7, 30].map((n) => ({
      label: 'Last ' + n + ' days',
      from: iso(subDays(today, n - 1)),
      to,
    })),
    { label: 'This month', from: iso(month), to },
    {
      label: 'Last month',
      from: iso(subMonths(month, 1)),
      to: iso(subDays(month, 1)),
    },
    { label: 'Last 90 days', from: iso(subDays(today, 89)), to },
    { label: 'All time', from: '', to },
  ]
}
export function periodQuery({ from, to }: Period) {
  const today = utcToday()
  const range = [7, 30, 90].find(
    (n) => to === iso(today) && from === iso(subDays(today, n - 1))
  )
  return {
    range: String(range ?? 'all'),
    before: to < iso(today) ? iso(addDays(parseISO(to), 1)) : '',
    start: range ? '' : from,
  }
}
