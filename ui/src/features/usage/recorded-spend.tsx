import { useEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ApiError, getJson, useMe } from '@/lib/api'
import { money } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { LoadingItems } from '@/components/ui/skeleton'
import { useOrganisation } from '@/components/layout/use-organisation'
import type { UsageMeter } from '../../../worker/billing/usage-contract'
import { FilterSelect } from './filter-select'
import { type Period, presets, periodQuery } from './period'
import { PeriodPicker } from './period-picker'
import { OrganisationStatement } from './statement'
import { UsageEvents } from './usage-events'

type Day = {
  date: string
  computersMinor: number | null
  tokensMinor: number | null
  backupsMinor: number | null
  accessMinor?: number | null
  meters?: UsageMeter[]
  tokenUnits?: number | null
  pending: boolean
}
type Usage = {
  version: 1
  accountId: string
  currency: 'AUD'
  timeZone: 'UTC'
  days: Day[]
  through: number
  nextCursor: string | null
}
type Spend = {
  days: {
    date: string
    computerCents: number
    pending: boolean
  }[]
  currency: 'AUD'
  more: boolean
}
const chartDate = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})

const product = 'Arc Forge PAYG'
export function RecordedSpend() {
  const me = useMe()
  const [group, setGroup] = useState('Usage type')
  const [interval, setInterval] = useState('Day')
  const [usageType, setUsageType] = useState('All usage types')
  const [filter, setFilter] = useState('All products')
  const [period, setPeriod] = useState<Period>(() => presets()[2])
  const { range, start, before } = periodQuery(period)
  const { active: current } = useOrganisation()
  const id = !me.isError && current?.role === 'owner' ? current.id : undefined
  const q = useInfiniteQuery({
    queryKey: ['spend', id, range, before],
    enabled: Boolean(id),
    initialPageParam: before,
    queryFn: async ({
      pageParam,
    }): Promise<{
      days: Day[]
      nextCursor: string | null
      through?: number
    }> => {
      const root = '/api/accounts/' + id
      const filter =
        '?range=' +
        range +
        (pageParam ? '&before=' + encodeURIComponent(pageParam) : '')
      try {
        const page = await getJson<Usage>(root + '/billing/usage' + filter)
        if (
          page.version === 1 &&
          page.accountId === id &&
          page.currency === 'AUD' &&
          page.timeZone === 'UTC'
        )
          return page
        throw new Error('Invalid spend')
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error
      }
      const page = await getJson<Spend>(root + '/spend' + filter)
      return {
        days: page.days.map((d) => ({
          date: d.date,
          computersMinor: d.computerCents,
          tokensMinor: null,
          backupsMinor: null,
          pending: d.pending,
        })),
        nextCursor: page.more ? page.days[0].date : null,
      }
    },
    getNextPageParam: (page) =>
      page.nextCursor && page.nextCursor > start ? page.nextCursor : null,
    refetchInterval: ({ state }) => {
      if (before) return false
      if (
        state.error instanceof ApiError &&
        [401, 403, 404].includes(state.error.status)
      )
        return false
      return state.error ? 30000 : 5000
    },
    refetchIntervalInBackground: true,
    gcTime: 0,
    retry: false,
  })
  // React Query preserves unchanged day arrays even when the read timestamp moves.
  // Only fetch the full statement early when a charge or its pending state changes.
  const client = useQueryClient()
  const latest = q.data?.pages[0]?.days
  const lastSpend = useRef<{ id: string; days: Day[] } | null>(null)
  useEffect(() => {
    const prior = lastSpend.current
    lastSpend.current = id && latest && !before ? { id, days: latest } : null
    if (!id || before || !latest || prior?.id !== id || prior.days === latest)
      return
    void client.invalidateQueries({
      queryKey: [
        'statement',
        '/api/accounts/' + encodeURIComponent(id) + '/billing/statement',
      ],
    })
    void client.invalidateQueries({
      queryKey: ['credit-preview', 'funding', id],
    })
  }, [client, id, latest, before])
  if (me.isPending) return <LoadingItems label='Loading organisations…' />
  if (me.isError)
    return (
      <Button onClick={() => void me.refetch()}>
        Retry loading organisations
      </Button>
    )
  if (!id)
    return <p role='status'>Organisation spend is available to owners.</p>
  const days =
    q.data?.pages
      .slice()
      .reverse()
      .flatMap((p) => p.days)
      .filter((day) => day.date >= start) ?? []
  const fmt = (n: number | null) =>
    n === null ? 'Unavailable' : money(n / 100, 'AUD', true)
  const services = [
    ['computersMinor', 'Cloud hosting'],
    ['tokensMinor', 'Tokens'],
    ['backupsMinor', 'Backups'],
    ['accessMinor', 'Users'],
  ] as const
  const totals = services
    .filter(
      ([key]) =>
        key !== 'accessMinor' || days.some((d) => d.accessMinor != null)
    )
    .map(([key, label]) => {
      const amounts = days.map((d) => d[key]).filter((n) => n != null)
      const value = amounts.reduce((a, b) => a + Math.round(b * 1e6), 0)
      return {
        key,
        label,
        value:
          amounts.length && Number.isSafeInteger(value) ? value / 1e6 : null,
        partial:
          amounts.length > 0 && (q.hasNextPage || amounts.length < days.length),
      }
    })

  const colors = ['#fb633e', '#489aff', '#a788ff', '#14b8a6']
  const selected = totals.filter(
    (t) => usageType === 'All usage types' || usageType === t.label
  )
  const events = days
    .slice()
    .reverse()
    .flatMap((day) =>
      totals.flatMap((t) => {
        const cost = day[t.key]
        if (cost == null) return []
        const common = {
          date: day.date,
          dayPending: day.pending,
          product,
          type: t.label,
          cost,
        }
        if (t.key === 'tokensMinor')
          return [{ ...common, units: day.tokenUnits ?? null }]
        // Storage and operation counts have different units. Use the daily ledger total.
        if (t.key === 'backupsMinor') return [{ ...common, units: null }]
        const meter = t.key === 'computersMinor' ? 'vultr_hour' : 'access_seat'
        const readings = day.meters?.filter((m) => m.meter === meter) ?? []
        const complete =
          readings.length > 0 &&
          readings.every(
            (m) =>
              Number.isSafeInteger(m.quantity) &&
              m.quantity >= 0 &&
              Number.isSafeInteger(Math.round(m.cost * 1e6))
          ) &&
          readings.reduce((sum, m) => sum + Math.round(m.cost * 1e6), 0) ===
            Math.round(cost * 1e6)
        return [
          {
            ...common,
            units: complete
              ? readings.reduce((sum, m) => sum + m.quantity, 0)
              : null,
          },
        ]
      })
    )
  const rows = new Map<string, Record<string, number>>()
  let previous: string | undefined
  for (const d of days) {
    const date = new Date(d.date)
    if (interval === 'Week')
      date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
    const key = date.toISOString().slice(0, 10)

    const step = (interval === 'Week' ? 7 : 1) * 86400000
    if (previous && Date.parse(key) - Date.parse(previous) > step)
      rows.set(
        new Date(Date.parse(previous) + step).toISOString().slice(0, 10),
        {}
      )
    const row = rows.get(key) ?? {}
    for (const t of selected) {
      const v = d[t.key]
      if (v == null) continue
      const name = group === 'Total' ? 'Recorded total' : t.label
      row[name] = (row[name] ?? 0) + v
    }
    previous = key
    rows.set(key, row)
  }
  const chart = Array.from(rows, ([date, row]) => ({ date, ...row }))
  const series =
    group === 'Total'
      ? ['Recorded total']
      : selected.filter((t) => t.value !== null).map((t) => t.label)
  return (
    <div className='mx-auto grid w-full max-w-[1080px] min-w-0 grid-cols-1 gap-4 pb-8'>
      <div className='flex flex-wrap items-center gap-2'>
        <PeriodPicker
          label='Spend period'
          value={period}
          onChange={setPeriod}
        />
        <FilterSelect
          aria-label='Filter by usage type'

          value={usageType}
          onChange={(e) => setUsageType(e.target.value)}
        >
          {['All usage types', ...totals.map((t) => t.label)].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </FilterSelect>
      </div>
      <OrganisationStatement key={id} accountId={id} overview />
      {q.isPending ? (
        <LoadingItems label='Loading spend…' layout='spend' />
      ) : q.isError ? (
        <div role='alert'>
          Spend unavailable.{' '}
          <Button variant='outline' onClick={() => void q.refetch()}>
            Retry
          </Button>
        </div>
      ) : !days.length ? (
        <p role='status'>No charges recorded for this period.</p>
      ) : (
        <>
          {me.data?.localStaging && (
            <p className='text-xs text-muted-foreground'>
              Cloud hosting and backups are simulated for this organisation.
              They don’t affect your balance.
            </p>
          )}
          <dl
            className={
              totals.length === 4
                ? 'grid gap-3 @lg/content:grid-cols-4'
                : 'grid gap-3 @lg/content:grid-cols-3'
            }
          >
            {totals.map((t) => (
              <div key={t.key} className='rounded-xl bg-card p-4'>
                <dt className='text-sm text-muted-foreground'>{t.label}</dt>
                <dd className='mt-2 text-xl font-semibold tabular-nums'>
                  {fmt(t.value)}
                  {t.partial && (
                    <span className='ml-2 text-xs font-normal text-muted-foreground'>
                      Partial
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <h2 className='mt-3 text-lg font-medium'>
            Spend per {interval.toLowerCase()}
          </h2>
          <div className='flex flex-wrap items-center gap-2 text-sm'>
            Group by
            <FilterSelect
              aria-label='Group by'
              value={group}
              onChange={(e) => setGroup(e.target.value)}
            >
              <option>Usage type</option>
              <option>Total</option>
            </FilterSelect>
            <FilterSelect
              aria-label='Interval'
              value={interval}
              onChange={(e) => setInterval(e.target.value)}
            >
              <option>Day</option>
              <option>Week</option>
            </FilterSelect>
          </div>
          <div className='min-w-0 rounded-xl bg-card p-4'>
            {events.length ? (
              <>
                <div className='h-56'>
                  <ResponsiveContainer width='100%' height='100%'>
                    <AreaChart data={chart} margin={{ top: 10, right: 12 }}>
                      <CartesianGrid vertical={false} stroke='var(--border)' />
                      <XAxis
                        dataKey='date'
                        tickFormatter={(v: string) =>
                          chartDate.format(new Date(v))
                        }
                        minTickGap={18}
                        fontSize={11}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tickFormatter={fmt}
                        width={54}
                        fontSize={11}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        cursor={false}
                        offset={16}
                        isAnimationActive={false}
                        content={({ active, label, payload }) => {
                          if (!active || !payload?.length || !label) return null
                          return (
                            <div className='rounded-lg bg-popover px-3 py-2 text-[12px] leading-4 font-medium text-popover-foreground shadow-md ring-1 ring-border'>
                              <div className='mb-1 font-semibold'>
                                {chartDate.format(new Date(label))}
                              </div>
                              <div className='grid grid-cols-[8px_auto_auto] items-center gap-x-1.5'>
                                {payload.map(({ name, color, value }) => (
                                  <div className='contents' key={String(name)}>
                                    <span
                                      className='size-2 rounded-[2px]'
                                      style={{ backgroundColor: color }}
                                    />
                                    <span>{name}</span>
                                    <span className='ps-3 text-end tabular-nums'>
                                      {fmt(Number(value))}
                                    </span>
                                  </div>
                                ))}
                                {payload.length > 1 && (
                                  <>
                                    <span className='col-start-2 font-semibold'>
                                      Total
                                    </span>
                                    <span className='ps-3 text-end font-semibold tabular-nums'>
                                      {fmt(
                                        payload.reduce(
                                          (sum, item) =>
                                            sum + Number(item.value),
                                          0
                                        )
                                      )}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          )
                        }}
                      />
                      {series.map((name) => {
                        const color =
                          colors[totals.findIndex((t) => t.label === name)] ??
                          colors[0]
                        return (
                          <Area
                            key={name}
                            dataKey={name}
                            stroke={color}
                            strokeWidth={1.6}
                            activeDot={{ r: 4, stroke: 'none' }}
                            fill={color}
                            fillOpacity={0.08}
                            dot={chart.length < 10 ? { r: 2 } : false}
                            isAnimationActive={false}
                          />
                        )
                      })}
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
                <div className='mt-2 flex flex-wrap gap-4 text-xs'>
                  {series.map((name) => (
                    <span key={name} className='flex items-center gap-2'>
                      <span
                        className='size-2 rounded-full'
                        style={{
                          background:
                            colors[totals.findIndex((t) => t.label === name)] ??
                            colors[0],
                        }}
                      />
                      {name}
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <p>No recorded charges for this usage type.</p>
            )}
          </div>
          <UsageEvents
            key={id}
            events={events}
            value={period}
            onChange={setPeriod}
            product={filter}
            products={[product]}
            onProduct={setFilter}
            type={usageType}
            setType={setUsageType}
          />
          {q.hasNextPage && (
            <Button
              variant='outline'
              disabled={q.isFetching}
              onClick={() => void q.fetchNextPage()}
            >
              Load earlier charges
            </Button>
          )}
        </>
      )}
    </div>
  )
}
