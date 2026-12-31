import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeft,
  CalendarClock,
  History,
  Copy,
  Download,
  EllipsisVertical,
  PowerOff,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  exportLink,
  useExportClaw,
  useImportClaw,
  useSetBackups,
} from '@/lib/backups-api'
import {
  type BackupPoint,
  type ClawBackups,
  type ImportReport,
  useBackups,
} from '@/lib/console-api'
import { since } from '@/lib/format'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import { More } from '@/components/more'
import { QueryView } from '@/components/page'

function BackToAgents() {
  return (
    <Button asChild variant='outline' size='sm' className='mb-4'>
      <Link to='/agents' search={{}}>
        Back to agents
      </Link>
    </Button>
  )
}

export function AgentBackups({ agent }: { agent: string }) {
  const query = useBackups()
  return (
    <div className='space-y-5'>
      <Link
        to='/agents'
        search={{}}
        className='inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-primary'
      >
        <ArrowLeft className='size-4' />
        Back to agents
      </Link>
      <QueryView query={query} what='Backups'>
        {(items) => {
          const backups = items.find((b) => b.claw === agent)
          return backups ? (
            <ClawBackupCard key={agent} backups={backups} />
          ) : (
            <p role='status'>Backups are not available for this agent.</p>
          )
        }}
      </QueryView>
    </div>
  )
}

export function AgentImport() {
  const query = useBackups()
  const [target, setTarget] = useState('')
  const [open, setOpen] = useState(false)
  return (
    <div className='max-w-3xl'>
      <BackToAgents />
      <Card>
        <CardHeader>
          <CardTitle>Import agent</CardTitle>
          <CardDescription>
            Import from an OpenClaw backup file. An import replaces the agent
            you choose.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <QueryView query={query} what='Import targets'>
            {(items) => {
              const available = items.filter((b) => b.importAvailable)
              const selected = available.find((b) => b.claw === target)
              if (!items.length)
                return (
                  <p className='text-sm'>
                    An account owner or admin must have an agent to import into.{' '}
                    <Link to='/create-agent' className='underline'>
                      Create an agent
                    </Link>{' '}
                    first if you need a new one.
                  </p>
                )
              if (!available.length)
                return (
                  <p className='text-sm' role='status'>
                    None of your agents can import backups.
                  </p>
                )
              return (
                <div className='grid gap-3'>
                  <p className='text-sm text-muted-foreground'>
                    To keep your current agents,{' '}
                    <Link to='/create-agent' className='underline'>
                      create an agent
                    </Link>{' '}
                    first, then select it here.
                  </p>
                  <Label htmlFor='import-target'>Target agent</Label>
                  <select
                    id='import-target'
                    className='w-full max-w-sm rounded-md border bg-background px-3 py-2 text-sm'
                    value={selected?.claw ?? ''}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    <option value='' disabled>
                      Choose an agent
                    </option>
                    {available.map((b) => (
                      <option key={b.claw} value={b.claw}>
                        {b.label} ({b.claw})
                      </option>
                    ))}
                  </select>
                  {selected && (
                    <>
                      <ImportRow
                        backups={selected}
                        onImport={() => setOpen(true)}
                      />
                      {open && (
                        <ImportDialog
                          key={selected.claw}
                          backups={selected}
                          close={() => setOpen(false)}
                        />
                      )}
                    </>
                  )}
                </div>
              )
            }}
          </QueryView>
        </CardContent>
      </Card>
    </div>
  )
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-AU', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })

// Restore is not in the console in V0 (17 November 2026): Arc Forge
// support restores by hand in V0.5; automatic restore is V1.

const done = (message: string, after?: () => void) => ({
  onSuccess: () => {
    toast.success(message)
    after?.()
  },
  onError: (e: Error) => toast.error(e.message),
})

function ClawBackupCard({ backups: b }: { backups: ClawBackups }) {
  const set = useSetBackups()
  const exportClaw = useExportClaw()
  const latest = b.points[0]
  const row = (p: BackupPoint) => <PointRow key={p.id} point={p} />

  const enabled = b.state === 'on'
  const schedule = /^\d/.test(b.every) ? 'Every ' + b.every : b.every
  return (
    <section className='space-y-5'>
      <div className='flex flex-wrap items-center gap-3'>
        <div className='grid size-11 place-items-center rounded-xl bg-primary/10 text-primary'>
          <ShieldCheck className='size-6' />
        </div>
        <h2 className='min-w-0 text-xl font-semibold break-words'>{b.label}</h2>
        <span className='inline-flex items-center gap-2 text-sm text-muted-foreground'>
          <span
            className={
              enabled
                ? 'size-2 rounded-full bg-ok'
                : 'size-2 rounded-full bg-muted-foreground'
            }
          />
          {enabled
            ? 'Last reported on'
            : b.state === 'off'
              ? 'Turned off'
              : 'Schedule not checked'}
        </span>
      </div>
      <div className='grid items-start gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]'>
        <div className='overflow-hidden rounded-2xl border bg-card'>
          <div className='flex flex-wrap items-center justify-between gap-3 p-5'>
            <h3 className='flex items-center gap-2 font-medium'>
              <History className='size-4 text-muted-foreground' />
              Backup history
            </h3>
            {b.state !== 'off' && (
              <div className='flex flex-wrap gap-2'>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant='ghost'
                      size='icon'
                      aria-label={`More for ${b.label}`}
                    >
                      <EllipsisVertical />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align='start'>
                    <DropdownMenuItem
                      disabled={set.isPending || !!b.job}
                      onSelect={() =>
                        set.mutate(
                          { claw: b.claw, on: false },
                          done(`Requested backup shutdown for ${b.label}`)
                        )
                      }
                    >
                      <PowerOff /> Turn off backups
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>
          <div className='grid gap-3 border-t p-5'>
            <p className='text-sm text-muted-foreground'>
              You can’t start a backup or turn on a schedule here.
              {b.state !== 'off' &&
                ' Existing schedules may still run until shutdown is confirmed.'}
            </p>
            {b.job && b.job.kind !== 'restore' && b.job.kind !== 'import' && (
              <p className='rounded-md border px-3 py-2 text-sm'>
                {jobText[b.job.kind]}
              </p>
            )}
            {b.restore && (
              <p className='rounded-md border px-3 py-2 text-sm'>
                {b.restore.state === 'running'
                  ? 'Restore running. Your claw is back in a few minutes.'
                  : b.restore.state === 'failed'
                    ? 'Restore failed. Your claw runs as it was before.'
                    : 'Restore done.'}
              </p>
            )}
            {latest ? (
              row(latest)
            ) : (
              <div className='py-5 text-center'>
                <p className='font-medium'>No saved backups yet</p>
                <p className='mt-1 text-sm text-muted-foreground'>
                  Completed backups will appear here.
                </p>
              </div>
            )}
            {b.points.length > 1 && (
              <More label={`Older backups (${b.points.length - 1})`}>
                <div className='grid gap-2'>{b.points.slice(1).map(row)}</div>
              </More>
            )}
          </div>
          {b.points.length > 0 && (
            <div className='border-t px-5 py-4 text-sm text-muted-foreground'>
              <span>To restore a backup, send its date and time to</span>{' '}
              <Link
                to='/support'
                className='underline underline-offset-4 hover:text-primary'
              >
                Arc Forge support
              </Link>
              .
            </div>
          )}
        </div>
        <div className='divide-y rounded-2xl border bg-card'>
          {enabled && (
            <div className='space-y-4 p-5'>
              <h3 className='flex items-center gap-2 font-medium'>
                <CalendarClock className='size-4 text-muted-foreground' />
                Automatic backups
              </h3>
              <dl className='space-y-2 text-sm'>
                <div className='flex justify-between gap-3'>
                  <dt className='text-muted-foreground'>Schedule</dt>
                  <dd>{schedule}</dd>
                </div>
              </dl>
            </div>
          )}
          <ExportRow
            backups={b}
            pending={exportClaw.isPending}
            onExport={() =>
              exportClaw.mutate(
                b.claw,
                done(
                  'Export started. The download link shows here when it is ready.'
                )
              )
            }
          />
        </div>
      </div>
    </section>
  )
}

const jobText: Record<NonNullable<ClawBackups['job']>['kind'], string> = {
  on: 'Turning backups on.',
  off: 'Turning backups off.',
  now: 'Backup running.',
  restore: 'Restore running.',
  delete: 'Deleting backups.',
  export: 'Export running.',
  update: 'OpenClaw update running. A backup can start when it ends.',
  import: 'Import running. Your claw is back in a few minutes.',
}

// Export: a plain stock OpenClaw archive of the claw as it is now. It holds
// the agent data; box keys stay on the box. The link works for one day.
function ExportRow({
  backups: b,
  pending,
  onExport,
}: {
  backups: ClawBackups
  pending: boolean
  onExport: () => void
}) {
  const e = b.export
  return (
    <div className='grid justify-items-start gap-3 p-5 text-sm'>
      <h3 className='text-base font-medium'>Export agent</h3>
      <span className='text-muted-foreground'>
        {!e || e.state === 'expired'
          ? 'Export a copy you can keep or move to another host.'
          : e.state === 'done'
            ? `Export ready · ${since(e.at)}`
            : e.state === 'failed'
              ? 'Export failed. Try again.'
              : 'Export running.'}
      </span>
      {e?.state === 'done' ? (
        <Button asChild variant='outline' size='sm'>
          <a href={exportLink(b.claw, e.id)} download>
            <Download /> Download
          </a>
        </Button>
      ) : (
        <Button
          variant='outline'
          size='sm'

          disabled={pending || !!b.job}
          onClick={onExport}
        >
          <Download /> Export
        </Button>
      )}
    </div>
  )
}

// Import (V0, 17 November 2026): an agent from a stock OpenClaw
// backup file lands in its own claw, so it replaces this claw's agent. A
// safety backup comes first; the report has names and counts only.
function ImportRow({
  backups: b,
  onImport,
}: {
  backups: ClawBackups
  onImport: () => void
}) {
  const i = b.import
  const open =
    i &&
    (i.state === 'uploading' || i.state === 'queued' || i.state === 'running')
  return (
    <div className='grid gap-2 border-t pt-3 text-sm'>
      <div className='flex flex-wrap items-center gap-2'>
        <span className='text-muted-foreground'>
          {open
            ? jobText.import
            : i?.state === 'done'
              ? `Agent imported · ${since(i.at)}`
              : i?.state === 'failed'
                ? 'Import failed. Your claw runs as it was before.'
                : 'Bring in an agent from an OpenClaw backup file.'}
        </span>
        <Button
          variant='outline'
          size='sm'
          className='ms-auto'
          disabled={!!b.job || !!open}
          onClick={onImport}
        >
          <Upload /> Import
        </Button>
      </div>
      {i?.report && !open && <ImportResult report={i.report} />}
    </div>
  )
}

function ImportResult({ report: r }: { report: ImportReport }) {
  if (r.result !== 'ok')
    return r.reason ? (
      <p className='text-muted-foreground'>Reason: {r.reason}.</p>
    ) : null
  return (
    <ul className='grid gap-1 text-muted-foreground'>
      {r.imported && <li>Agent: {r.imported}</li>}
      {!!r.plugins?.length && (
        <li>Plugins to install again: {r.plugins.join(', ')}</li>
      )}
      {!!r.channels?.length && (
        <li>Channels to check or pair again: {r.channels.join(', ')}</li>
      )}
    </ul>
  )
}

// The steps a person gives their own OpenClaw agent: stock commands only
// (OpenClaw docs/cli/backup.md and docs/install/migrating.md).
export const EXPORT_PROMPT = `Make a backup file of yourself that I can import into Arc Forge. Use only stock OpenClaw commands.
1. Run "openclaw agents list". Tell me your agent id. An import brings exactly one agent.
2. Run "openclaw backup create --dry-run --json". Every part must be inside the state folder (~/.openclaw). If your workspace or config is outside it, stop and tell me.
3. Run "openclaw backup create --verify --output ~/Backups/openclaw".
4. Tell me the path and the size of the new .tar.gz file. Do not open or change it.`

function ImportDialog({
  backups: b,
  close,
}: {
  backups: ClawBackups
  close: () => void
}) {
  const imp = useImportClaw()
  const [file, setFile] = useState<File | null>(null)
  const [sent, setSent] = useState(0)
  const tooBig = !!file && file.size > 5 * 1024 ** 3
  const copy = () =>
    navigator.clipboard
      .writeText(EXPORT_PROMPT)
      .then(() => toast.success('Steps copied'))
      .catch(() => toast.error('Could not copy. Select the text instead.'))
  return (
    <AlertDialog open onOpenChange={(o) => !o && !imp.isPending && close()}>
      <AlertDialogContent className='max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto'>
        <AlertDialogHeader>
          <AlertDialogTitle>Import an agent into {b.label}</AlertDialogTitle>
          <AlertDialogDescription>
            The agent in the file replaces the agent of this claw. A backup of
            this claw is made first. The file holds the agent's sign-ins and
            keys: keep it private.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className='grid gap-2 text-sm'>
          <p className='font-medium'>1. Ask your agent to make the file</p>
          <pre className='max-h-40 overflow-auto rounded-md border bg-muted p-2 text-xs whitespace-pre-wrap'>
            {EXPORT_PROMPT}
          </pre>
          <div>
            <Button variant='outline' size='sm' onClick={copy}>
              <Copy /> Copy the steps
            </Button>
          </div>
          <label className='mt-2 font-medium' htmlFor={`import-${b.claw}`}>
            2. Choose the .tar.gz file
          </label>
          <input
            id={`import-${b.claw}`}
            type='file'
            accept='.tar.gz,application/gzip'
            disabled={imp.isPending}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          {tooBig && (
            <p className='text-destructive'>The file is larger than 5 GB.</p>
          )}
          {imp.isPending && file && (
            <p className='text-muted-foreground'>
              Sending {Math.floor((sent / file.size) * 100)}%
            </p>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={imp.isPending}>Cancel</AlertDialogCancel>
          <Button
            disabled={!file || tooBig || imp.isPending}
            onClick={() =>
              file &&
              imp.mutate(
                { claw: b.claw, file, onProgress: setSent },
                done(
                  'Import started. The result shows here when it is done.',
                  close
                )
              )
            }
          >
            <Upload /> Replace the agent
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function PointRow({ point }: { point: BackupPoint }) {
  const at = when(point.at)
  return (
    <div className='flex flex-wrap items-center gap-2 text-sm'>
      <span className='font-medium tabular-nums'>{at}</span>
      <span className='text-muted-foreground'>
        {since(point.at)}
        {point.kind === 'before-restore' && ' · made before a restore'}
        {point.kind === 'manual' && ' · made by you'}
      </span>
      <Button
        variant='ghost'
        size='sm'
        className='ms-auto'
        aria-label={`Copy backup time for ${at}`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(point.at)
            toast.success('Backup time copied')
          } catch {
            toast.error(`Copy this backup time for support: ${point.at}`)
          }
        }}
      >
        <Copy /> Copy backup time
      </Button>
    </div>
  )
}
