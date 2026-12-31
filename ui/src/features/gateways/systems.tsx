import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

type Target = {
  computerId: string
  gatewayId: string
  generation: number
  nodeId: string | null
}
type Row = {
  target: Target
  agents: { agentId: string; upstreamAgentId: string }[]
  metrics: {
    cpuPercent: number | null
    memoryBytes: number | null
    storageBytes: number | null
  } | null
  backup: { retentionDays: number | null; lastSuccess: number | null } | null
  desktop: { control: boolean; audio: boolean } | null
}
function bytes(n: number | null | undefined) {
  return n == null ? 'Unavailable' : (n / 1024 ** 3).toFixed(1) + ' GiB'
}
export function Systems({
  rows,
  open,
}: {
  rows: Row[]
  open: ((target: Target) => void) | null
}) {
  const [search, setSearch] = useState('')
  const filtered = rows.filter((r) =>
    (r.target.nodeId ?? r.target.computerId)
      .toLowerCase()
      .includes(search.trim().toLowerCase())
  )
  return (
    <section className='grid gap-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <h2 className='text-xl font-medium'>Systems ({filtered.length})</h2>
        <input
          className='rounded-md border bg-background px-3 py-2 text-sm'
          type='search'
          aria-label='Search systems'
          placeholder='Search systems'
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {!filtered.length && <p>No systems to show.</p>}
      {filtered.map(({ target, agents, metrics, backup, desktop }) => (
        <article
          key={JSON.stringify(target)}
          className='grid gap-4 rounded-md border bg-card p-5'
        >
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <h3 className='font-medium'>
              {target.nodeId ?? target.computerId}
            </h3>
            {desktop && open && (
              <Button variant='outline' onClick={() => open(target)}>
                View desktop
              </Button>
            )}
          </div>
          {target.nodeId && <p>Paired with {target.computerId}</p>}
          {agents.length > 0 && (
            <p className='text-sm'>
              On this computer ·{' '}
              {agents.map((a) => a.upstreamAgentId).join(', ')}
            </p>
          )}
          <dl className='grid grid-cols-3 gap-2 border-t pt-4 text-sm'>
            <div>
              <dt>CPU</dt>
              <dd>
                {metrics?.cpuPercent == null
                  ? 'Unavailable'
                  : metrics.cpuPercent + '%'}
              </dd>
            </div>
            <div>
              <dt>Memory</dt>
              <dd>{bytes(metrics?.memoryBytes)}</dd>
            </div>
            <div>
              <dt>Storage</dt>
              <dd>{bytes(metrics?.storageBytes)}</dd>
            </div>
          </dl>
          {backup && (
            <p className='text-sm'>
              Backups cover all agents on this computer. Last success ·{' '}
              {backup.lastSuccess == null
                ? 'Unknown'
                : new Date(backup.lastSuccess).toLocaleString()}
              . Retention ·{' '}
              {backup.retentionDays == null
                ? 'Unknown'
                : backup.retentionDays + ' days'}
              .
            </p>
          )}
        </article>
      ))}
    </section>
  )
}

type Session = {
  id: string
  stream: MediaStream
  close: () => void
  control: null | { active: boolean; toggle: () => void }
  audio: null | { active: boolean; toggle: () => void }
}
// Only mount for an authorised observation. The bridge invalidates the
// session on disconnect or revocation, owns input and requests audio.
export function Desktop({ session }: { session: Session }) {
  const panel = useRef<HTMLElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const [fit, setFit] = useState(true)
  const [message, setMessage] = useState('')
  const { stream, control, audio } = session
  useLayoutEffect(() => {
    const element = video.current!
    element.srcObject = stream
    return () => {
      if (document.pictureInPictureElement === element)
        void document.exitPictureInPicture().catch(() => {})
      element.pause()
      element.srcObject = null
      element.load()
    }
  }, [stream, session.id])
  async function display(pip: boolean) {
    try {
      setMessage('')
      if (pip) {
        if (document.pictureInPictureElement === video.current)
          await document.exitPictureInPicture()
        else await video.current?.requestPictureInPicture()
      } else if (document.fullscreenElement === panel.current)
        await document.exitFullscreen()
      else await panel.current?.requestFullscreen()
    } catch {
      setMessage('This view isn’t available in your browser.')
    }
  }
  return (
    <section
      ref={panel}
      className='flex h-[75vh] flex-col gap-3 rounded-md border bg-card p-3'
    >
      <div className='min-h-0 flex-1 overflow-auto bg-black'>
        <video
          aria-label='Remote desktop'
          onPause={() =>
            setMessage('Playback paused. Resume to continue viewing.')
          }
          onPlaying={() => setMessage('')}
          autoPlay
          playsInline
          muted={!audio?.active}
          ref={video}
          className={
            fit ? 'size-full object-contain' : 'h-auto w-auto max-w-none'
          }
        />
      </div>
      <div className='flex flex-wrap gap-2'>
        <Button variant='outline' onClick={() => setFit(!fit)}>
          {fit ? 'Actual size' : 'Fit to window'}
        </Button>
        {
          <Button
            variant='outline'
            onClick={() =>
              void video.current
                ?.play()
                .catch(() =>
                  setMessage('Playback unavailable. Reconnect to the desktop.')
                )
            }
          >
            Play desktop
          </Button>
        }
        {document.fullscreenEnabled && (
          <Button variant='outline' onClick={() => void display(false)}>
            Fullscreen
          </Button>
        )}
        {document.pictureInPictureEnabled && (
          <Button variant='outline' onClick={() => void display(true)}>
            Picture in picture
          </Button>
        )}
        {control && (
          <Button aria-pressed={control.active} onClick={control.toggle}>
            {control.active ? 'Release control' : 'Request control'}
          </Button>
        )}
        {audio && (
          <Button
            variant='outline'
            aria-pressed={audio.active}
            onClick={audio.toggle}
          >
            Audio
          </Button>
        )}
        <Button variant='outline' onClick={session.close}>
          Disconnect
        </Button>
      </div>
      {message && <p role='status'>{message}</p>}
    </section>
  )
}
