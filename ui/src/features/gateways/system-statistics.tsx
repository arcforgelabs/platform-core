import { useState, useId } from 'react'
import { Cpu, MemoryStick, HardDrive } from 'lucide-react'

export type SystemSpec = {
  os: string
  cpu: string
  ram: number
  location?: string
  cpuHistory: number[]
  memoryHistory: number[]
  timestamps: number[]
  volumes: { name: string; total: number; used: number }[]
}

export function SystemStatistics({ spec }: { spec: SystemSpec }) {
  return (
    <div className='grid grid-cols-2 gap-3 @2xl:grid-cols-3'>
      <ResourceHistory
        label='CPU'
        timestamps={spec.timestamps}
        samples={spec.cpuHistory}
        capacity={spec.cpu}
      />
      <ResourceHistory
        label='Memory'
        timestamps={spec.timestamps}
        samples={spec.memoryHistory}
        capacity={spec.ram}
      />
      <div className='col-span-2 rounded-2xl bg-card p-4 @2xl:col-span-1'>
        <span className='flex items-center gap-2 text-sm text-muted-foreground'>
          <HardDrive size={16} />
          Storage used
        </span>
        {spec.volumes.map((v) => (
          <div key={v.name} className='mt-3 text-xs'>
            <div className='mb-2 flex justify-between gap-2'>
              <span className='truncate'>{v.name}</span>
              <span className='shrink-0 text-muted-foreground tabular-nums'>
                {v.used} / {v.total} GB
              </span>
            </div>
            <div className='h-1.5 rounded-full bg-muted'>
              <div
                className='h-full rounded-full bg-violet-400'
                style={{ width: (v.used / v.total) * 100 + '%' }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
function ResourceHistory({
  label,
  timestamps,
  samples,
  capacity,
}: {
  label: 'CPU' | 'Memory'
  timestamps: number[]
  samples: number[]
  capacity: string | number
}) {
  const [cursor, inspect] = useState<number | null>(null)
  const gradient = useId()
  const last = samples.length - 1
  const index = Math.min(cursor ?? last, last)
  const x = (i: number) => (i / Math.max(last, 1)) * 300
  const y = (pct: number) => 55 - pct * 0.52
  const points = samples.map((v, i) => x(i) + ',' + y(v)).join(' ')
  const Icon = label === 'CPU' ? Cpu : MemoryStick
  const value =
    typeof capacity === 'number'
      ? ((capacity * samples[index]) / 100).toFixed(1) + ' GB'
      : Math.round(samples[index]) + '%'
  return (
    <div className='relative min-w-0 overflow-hidden rounded-2xl bg-card px-3 pt-4 pb-16 text-xs text-muted-foreground @sm:px-4'>
      <small className='mb-2 flex items-center gap-2 text-sm [&>span]:ml-auto [&>span]:hidden [&>span]:text-xs @xl:[&>span]:block'>
        <Icon size={16} />
        {label}
        <span>
          {cursor === null
            ? 'Latest'
            : index === last
              ? 'Now'
              : new Date(timestamps[index]).toLocaleTimeString()}
        </span>
      </small>
      <strong className='mr-1 text-lg font-medium text-foreground tabular-nums'>
        {value}
      </strong>
      <span>
        {typeof capacity === 'number' ? '/ ' + capacity + ' GB' : capacity}
      </span>
      <svg
        className={
          'absolute inset-x-0 bottom-0 h-14 w-full cursor-crosshair ' +
          (label === 'CPU' ? 'text-teal-500' : 'text-blue-400')
        }
        viewBox='0 0 300 58'
        preserveAspectRatio='none'
        role='img'
        aria-label={label + ' recent samples, ' + value}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          inspect(
            Math.max(
              0,
              Math.min(
                last,
                Math.round(((e.clientX - rect.left) / rect.width) * last)
              )
            )
          )
        }}
        onPointerLeave={() => inspect(null)}
      >
        <defs>
          <linearGradient id={gradient} x1='0' y1='0' x2='0' y2='1'>
            <stop stopColor='currentColor' stopOpacity='.38' />
            <stop offset='1' stopColor='currentColor' stopOpacity='.02' />
          </linearGradient>
        </defs>
        <polygon
          fill={'url(#' + gradient + ')'}
          points={'0,58 ' + points + ' 300,58'}
        />
        <polyline
          points={points}
          fill='none'
          stroke='currentColor'
          strokeWidth='1.7'
          vectorEffect='non-scaling-stroke'
          strokeLinejoin='round'
        />
        {cursor !== null && (
          <line
            x1={x(index)}
            x2={x(index)}
            y1='0'
            y2='58'
            stroke='currentColor'
            opacity='.5'
          />
        )}
        <circle
          cx={Math.max(3, Math.min(297, x(index)))}
          cy={y(samples[index])}
          r='2.6'
          fill='currentColor'
        />
      </svg>
    </div>
  )
}
