import { useEffect, useState } from 'react'
import { lastState, lineColor } from '@/lib/agent-status'
import { CHECKS_MAX, type Claw } from '@/lib/api'
import { useBackups } from '@/lib/console-api'
import { since } from '@/lib/format'
import { cn } from '@/lib/utils'
import { LoadingValue } from '@/components/ui/skeleton'
import { archiveLabel } from '@/features/claws/agent-labels'

const states = {
  ok: 'Online',
  down: 'Offline',
  off: 'Off',
  unknown: 'Unknown',
}

function LastBackup({ id }: { id: string }) {
  const backups = useBackups()
  const backup = !backups.error && backups.data?.find((b) => b.claw === id)
  const latest =
    backup &&
    backup.points.reduce((last, point) => {
      const time = Date.parse(point.at)
      return time > last ? time : last
    }, 0)
  return (
    <div>
      <dt className='text-sm text-muted-foreground'>Last backup</dt>
      <dd className='mt-1 font-medium'>
        {backups.isPending ? (
          <LoadingValue />
        ) : !backup ? (
          'Unavailable'
        ) : latest ? (
          <time
            dateTime={new Date(latest).toISOString()}
            title={new Date(latest).toLocaleString()}
          >
            {since(new Date(latest).toISOString())}
          </time>
        ) : backup.points.length ? (
          'Unavailable'
        ) : (
          'No backups yet'
        )}
      </dd>
    </div>
  )
}

export function ManagedHealth({
  claw,
  backupId,
}: {
  claw?: Claw
  backupId: string | null
}) {
  const checks = claw?.checks?.slice(-CHECKS_MAX) ?? []
  const last = checks[checks.length - 1]
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const update = () => setNow(Date.now())
    const timer = setInterval(update, 30_000)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  // A sleeping tab may still hold an old successful probe. The Worker
  // considers a status current for three minutes.
  const stale = last && !(Date.parse(last.at) >= now - 180_000)
  const state = claw && !stale ? lastState(claw) : 'unknown'
  const archive =
    claw?.archive && claw.archive !== 'available' && archiveLabel[claw.archive]

  return (
    <section
      aria-label='Gateway health'
      className='space-y-5 rounded-2xl bg-card p-5'
    >
      <dl className='grid gap-4 sm:grid-cols-3'>
        <div>
          <dt className='text-sm text-muted-foreground'>Gateway status</dt>
          <dd className='mt-1 flex items-center gap-2 font-medium'>
            <span
              aria-hidden
              className={cn(
                'size-2 rounded-full',
                archive ? 'bg-muted-foreground/40' : lineColor[state]
              )}
            />
            {archive || states[state]}
          </dd>
        </div>
        <div>
          <dt className='text-sm text-muted-foreground'>OpenClaw version</dt>
          <dd className='mt-1 font-medium wrap-anywhere'>
            {claw?.version || 'Unavailable'}
          </dd>
        </div>
        {backupId && <LastBackup id={backupId} />}
      </dl>
      <div className='space-y-2 border-t pt-4 text-sm'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h3 className='font-medium'>Recent checks</h3>
          <span className='text-muted-foreground'>
            {last && Number.isFinite(Date.parse(last.at)) ? (
              <time
                dateTime={last.at}
                title={new Date(last.at).toLocaleString()}
              >
                Last check {since(last.at, now)}
              </time>
            ) : (
              'No recent checks'
            )}
          </span>
        </div>
        <ol aria-label='Gateway checks, oldest first' className='flex gap-1'>
          {Array.from({ length: CHECKS_MAX - checks.length }, (_, i) => (
            <li
              key={'empty-' + i}
              aria-hidden
              title='Not recorded'
              className='h-3 flex-1 bg-muted-foreground/25'
            />
          ))}

          {checks.map((check, i) => {
            const label =
              new Date(check.at).toLocaleString() + ' · ' + states[check.state]
            return (
              <li
                key={i}
                title={label}
                className={cn('h-3 flex-1', lineColor[check.state])}
              >
                <span className='sr-only'>{label}</span>
              </li>
            )
          })}
        </ol>
        <div className='flex items-center gap-3 text-xs text-muted-foreground'>
          <span>Older</span>
          <span aria-hidden className='flex-1 border-t border-dashed' />
          {checks.length < CHECKS_MAX && (
            <span className='inline-flex items-center gap-1.5'>
              <span aria-hidden className='size-2 bg-muted-foreground/25' />
              Not recorded
            </span>
          )}
          <span aria-hidden className='flex-1 border-t border-dashed' />
          <span>Latest</span>
        </div>
      </div>
    </section>
  )
}
