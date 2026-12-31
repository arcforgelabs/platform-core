import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Download, Laptop } from 'lucide-react'
import type { AccountSummary } from '@/lib/accounts-api'
import { useMe } from '@/lib/api'
import {
  desktopDownloads,
  type DesktopDownloads,
  DOWNLOADS,
  WARP,
} from '@/lib/downloads'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { computerSetupPrompt } from './computer-setup-prompt'

// Connect a computer to an agent box: the stock OpenClaw app in node mode,
// stock device pairing on the box (worker/routes/devices.ts). An Owner or
// Admin connects their own computer with no approval step; anyone else on
// the box waits for an Owner or Admin (24 November 2026).

type Box = { id: string; label: string; account: string; role: Role }
type Role = AccountSummary['role']
type Request = {
  id: string
  device_id: string
  name: string
  platform: string
  requested_at: number
}
type Device = {
  id: string
  name: string
  platform: string
  connected: boolean
  last_seen: number | null
}
export type Devices = {
  box: string
  url: string
  can_approve: boolean
  checked_at: number | null
  requests: Request[]
  // Owners and Admins: computers refused on this box. They stay refused.
  refused?: { device_id: string; name: string; refused_at: number }[]
  devices: Device[]
  job: { kind: string; state: string } | null
  last: {
    kind: string
    state: string
    at: number
    approved?: string | null
  } | null
}

async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown
): Promise<T> {
  const response = await fetch(path, {
    method,
    headers:
      body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(data?.error ?? 'The request failed. Try again.')
  }
  return response.json()
}

function SystemLogo({ logo }: { logo: 'windows' | 'ubuntu' | 'apple' }) {
  return (
    <svg aria-hidden className='size-4' viewBox='0 0 24 24' fill='currentColor'>
      {logo === 'windows' && (
        <path d='M2 2h9v9H2zm11 0h9v9h-9zM2 13h9v9H2zm11 0h9v9h-9z' />
      )}
      {logo === 'ubuntu' && (
        <>
          <circle
            cx='12'
            cy='12'
            r='6'
            fill='none'
            stroke='currentColor'
            strokeWidth='2'
          />
          <path
            d='M6 12H3m12-5 2-3m-2 13 2 3'
            stroke='currentColor'
            strokeWidth='2'
          />
          <circle cx='3' cy='12' r='2' />
          <circle cx='17' cy='4' r='2' />
          <circle cx='17' cy='20' r='2' />
        </>
      )}
      {logo === 'apple' && (
        <path d='M16 2c0.1 1.4 -0.5 2.5 -1.3 3.4 -0.8 0.9 -1.9 1.4 -3 1.3 -0.1 -1.2 0.5 -2.4 1.2 -3.2 0.8 -0.9 2 -1.5 3.1 -1.5ZM19.7 17.6c-0.9 2 -2.2 4.4 -4 4.4 -1.2 0 -1.6 -0.8 -3.3 -0.8 -1.7 0 -2.1 0.8 -3.3 0.8 -1.7 0 -3 -2.1 -4 -4.1 -1.9 -4 -1.3 -7.5 0.6 -9.4 1.1 -1.1 2.4 -1.6 3.7 -1.6 1.5 0 2.5 0.8 3.2 0.8 0.7 0 1.9 -0.8 3.6 -0.8 1.3 0 2.7 0.7 3.6 1.8 -3.3 1.9 -2.7 6.4 0.8 7.9l-0.9 1Z' />
      )}
    </svg>
  )
}

function CopySetupPrompt({
  url,
  canApprove,
  desktop,
}: {
  desktop: DesktopDownloads
  url: string
  canApprove: boolean
}) {
  const [message, setMessage] = useState('')
  return (
    <div className='flex flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-lg border bg-muted/30 px-4 py-3'>
      <div>
        <p className='font-medium'>Set up with an AI assistant</p>
        <p className='text-muted-foreground'>
          Paste the prompt on the computer you want to set up.
        </p>
      </div>
      <Button
        variant='outline'
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(
              computerSetupPrompt(url, canApprove, desktop)
            )
            setMessage('Prompt copied.')
          } catch {
            setMessage(
              'Clipboard unavailable. Allow clipboard access and try again.'
            )
          }
        }}
      >
        <Copy /> Copy setup prompt
      </Button>
      <p
        role='status'
        className={message ? 'w-full text-muted-foreground' : 'sr-only'}
      >
        {message}
      </p>
    </div>
  )
}

function CopyAddress({ url }: { url: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className='flex items-center gap-2'>
      <code className='min-w-0 flex-1 truncate rounded-md bg-muted px-3 py-2 font-mono text-xs'>
        {url}
      </code>
      <Button
        size='icon'
        variant='outline'
        aria-label='Copy the agent address'
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => setCopied(true))
        }}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  )
}

function when(ms: number | null) {
  return ms ? new Date(ms).toLocaleString() : 'never'
}

export function BoxDevices({ box }: { box: Box }) {
  const desktop = desktopDownloads(useMe().data?.staff === true)
  const installers = [
    { name: 'Windows', href: desktop.windows.href, logo: 'windows' },
    { name: 'Ubuntu', href: desktop.ubuntu.href, logo: 'ubuntu' },
    { name: 'macOS', href: desktop.mac.href, logo: 'apple' },
  ] as const

  const path =
    '/api/accounts/' +
    encodeURIComponent(box.account) +
    '/boxes/' +
    encodeURIComponent(box.id) +
    '/devices'
  const queryKey = ['devices', path]
  const client = useQueryClient()
  const data = useQuery({
    queryKey,
    queryFn: () => request<Devices>(path),
    // A box job takes about a minute: look again while one is open.
    refetchInterval: (q) => (q.state.data?.job ? 15000 : false),
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function act(action: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await action()
      await client.invalidateQueries({ queryKey })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Request failed.')
    } finally {
      setBusy(false)
    }
  }

  const d = data.data
  const working = !!d?.job
  return (
    <div className='min-w-0 space-y-6 text-sm'>
      {data.isError && (
        <p role='alert' className='text-destructive'>
          Could not load the computers for this agent.
        </p>
      )}
      {d && (
        <>
          <CopySetupPrompt
            desktop={desktop}
            url={d.url}
            canApprove={d.can_approve}
          />
          <ol className='divide-y'>
            <Step n={1} title='Sign in'>
              <p className='text-muted-foreground'>
                In Cloudflare One, choose Zero Trust. Enter{' '}
                <code className='font-mono'>{WARP.team}</code> and sign in with
                your Arc Forge account.
              </p>
              <Button asChild variant='outline'>
                <a href={WARP.href} target='_blank' rel='noreferrer'>
                  <Download /> Cloudflare One
                </a>
              </Button>
              <p className='text-muted-foreground'>
                Only need chat? After signing in,{' '}
                <a
                  className='underline underline-offset-2'
                  href={d.url}
                  target='_blank'
                  rel='noreferrer'
                >
                  open browser chat
                </a>
                .
              </p>
            </Step>
            <Step n={2} title='Install the app'>
              <p className='text-muted-foreground'>
                Arc Forge Desktop runs on Windows x64 and Ubuntu x64. The
                unsigned Windows prerelease requires Microsoft Edge WebView2.
                Verify its checksum, extract the folder, then run
                ArcForgeOpenClaw.exe.
              </p>
              {desktop.staff && (
                <p className='text-muted-foreground'>
                  Ubuntu downloads Arc Chromium Desktop for staff. Sign in to
                  GitHub with Platform access. Install Google Chrome Stable
                  first. Without Platform access, use the{' '}
                  <a
                    className='underline'
                    href={desktop.publicUbuntu.href}
                    target='_blank'
                    rel='noreferrer'
                  >
                    public Ubuntu installer
                  </a>{' '}
                  and its{' '}
                  <a
                    className='underline'
                    href={desktop.publicUbuntu.installGuide}
                    target='_blank'
                    rel='noreferrer'
                  >
                    public Ubuntu guide and checksums
                  </a>
                  .
                </p>
              )}
              <div className='grid grid-cols-1 gap-2 sm:grid-cols-3'>
                {installers.map(({ name, href, logo }) => (
                  <Button
                    key={name}
                    asChild
                    variant='outline'
                    className='h-11 justify-start'
                  >
                    <a href={href} target='_blank' rel='noreferrer'>
                      <span className='text-primary'>
                        <SystemLogo logo={logo} />
                      </span>
                      {name}
                    </a>
                  </Button>
                ))}
              </div>
              <div className='flex flex-wrap gap-x-4 gap-y-2 text-muted-foreground'>
                <a
                  className='underline underline-offset-2'
                  href={desktop.windows.installGuide}
                  target='_blank'
                  rel='noreferrer'
                >
                  Windows guide and checksums
                </a>
                <a
                  className='underline underline-offset-2'
                  href={desktop.ubuntu.installGuide}
                  target='_blank'
                  rel='noreferrer'
                >
                  Ubuntu guide and checksums
                </a>
                <a
                  className='underline underline-offset-2'
                  href={desktop.mac.installGuide}
                  target='_blank'
                  rel='noreferrer'
                >
                  macOS guide and checksums
                </a>
                <a
                  className='underline underline-offset-2'
                  href={DOWNLOADS.linux.href}
                  target='_blank'
                  rel='noreferrer'
                >
                  Other Linux builds
                </a>
              </div>
            </Step>
            <Step n={3} title='Add the Gateway'>
              <p className='text-muted-foreground'>
                In Arc Forge Desktop, add this Gateway in Connection Settings.
                For chat only, stop here.
              </p>
              <CopyAddress url={d.url} />
            </Step>
            <Step n={4} title='Pair the computer'>
              <p className='text-muted-foreground'>
                For Windows device access, add this Gateway in node mode using{' '}
                <a
                  className='underline underline-offset-2'
                  href={DOWNLOADS.windowsNode.href}
                  target='_blank'
                  rel='noreferrer'
                >
                  Windows Companion
                </a>
                . On Mac, connect in Remote mode to register the app as a node.
                On Linux, use the{' '}
                <a
                  className='underline underline-offset-2'
                  href='https://docs.openclaw.ai/nodes/node-host'
                  target='_blank'
                  rel='noreferrer'
                >
                  OpenClaw node host
                </a>
                .
              </p>
              {d.can_approve ? (
                <>
                  <Button
                    disabled={busy || working}
                    onClick={() =>
                      void act(() => request(path + '/connect', 'POST', {}))
                    }
                  >
                    <Laptop /> Connect this computer
                  </Button>
                  <p className='text-muted-foreground'>
                    For 10 minutes, a single new request is approved
                    automatically. To verify the device first, skip this button
                    and approve it below.
                  </p>
                </>
              ) : (
                <p className='text-muted-foreground'>
                  An Owner or Admin must approve your computer. It shows below
                  as waiting.
                </p>
              )}
            </Step>
          </ol>

          {working && (
            <p role='status' className='text-muted-foreground'>
              {d.job!.kind === 'device-auto'
                ? 'Waiting for a pairing request. Start the node connection on your computer.'
                : 'The agent box is working on it. This takes about a minute.'}
            </p>
          )}
          {d.last && !working && <LastResult last={d.last} devices={d} />}

          <section
            aria-label='Waiting computers'
            className='space-y-3 border-t pt-5'
          >
            <div className='flex items-center justify-between gap-2'>
              <h3 className='font-medium'>Waiting for approval</h3>
              <Button
                size='sm'
                variant='ghost'
                disabled={busy || working}
                onClick={() =>
                  void act(() => request(path + '/check', 'POST', {}))
                }
              >
                Check again
              </Button>
            </div>
            {d.requests.length === 0 ? (
              <p className='text-muted-foreground'>
                No computer is waiting. Last check: {when(d.checked_at)}.
              </p>
            ) : (
              <ul className='divide-y rounded-lg border'>
                {d.requests.map((r) => (
                  <li
                    key={r.id}
                    className='flex flex-wrap items-center justify-between gap-2 px-3 py-2'
                  >
                    <span className='min-w-0'>
                      <span className='font-medium'>
                        {r.name || 'Computer'}
                      </span>{' '}
                      <span className='text-muted-foreground'>
                        {r.platform} · asked {when(r.requested_at)}
                      </span>
                    </span>
                    {d.can_approve ? (
                      <span className='flex gap-1'>
                        <Button
                          size='sm'
                          disabled={busy || working}
                          aria-label={`Approve ${r.name}`}
                          onClick={() =>
                            void act(() =>
                              request(path + '/requests/' + r.id, 'POST', {
                                action: 'approve',
                              })
                            )
                          }
                        >
                          Approve
                        </Button>
                        <Button
                          size='sm'
                          variant='ghost'
                          disabled={busy || working}
                          aria-label={`Refuse ${r.name}`}
                          onClick={() =>
                            void act(() =>
                              request(path + '/requests/' + r.id, 'POST', {
                                action: 'refuse',
                              })
                            )
                          }
                        >
                          Refuse
                        </Button>
                      </span>
                    ) : (
                      <span className='text-muted-foreground'>Waiting</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section
            aria-label='Connected computers'
            className='space-y-3 border-t pt-5'
          >
            <h3 className='font-medium'>Connected computers</h3>
            {d.devices.length === 0 ? (
              <p className='text-muted-foreground'>No computer yet.</p>
            ) : (
              <ul className='divide-y rounded-lg border'>
                {d.devices.map((c) => (
                  <li
                    key={c.id}
                    className='flex flex-wrap items-center justify-between gap-2 px-3 py-2'
                  >
                    <span className='flex min-w-0 items-center gap-2'>
                      <span
                        aria-hidden
                        className={
                          'size-2 shrink-0 rounded-full ' +
                          (c.connected
                            ? 'bg-emerald-500'
                            : 'bg-muted-foreground')
                        }
                      />
                      <span className='truncate font-medium'>
                        {c.name || 'Computer'}
                      </span>
                      <span className='text-muted-foreground'>
                        {c.connected ? 'Online' : 'Offline'}
                      </span>
                    </span>
                    {d.can_approve && (
                      <Button
                        size='sm'
                        variant='ghost'
                        disabled={busy || working}
                        aria-label={`Remove ${c.name}`}
                        onClick={() =>
                          void act(() => request(path + '/' + c.id, 'DELETE'))
                        }
                      >
                        Remove
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {d.can_approve && !!d.refused?.length && (
            <section aria-label='Refused computers' className='space-y-2'>
              <h3 className='font-medium'>Refused</h3>
              <p className='text-muted-foreground'>
                A refused computer cannot ask again until you allow it.
              </p>
              <ul className='divide-y rounded-lg border'>
                {d.refused.map((c) => (
                  <li
                    key={c.device_id}
                    className='flex flex-wrap items-center justify-between gap-2 px-3 py-2'
                  >
                    <span className='min-w-0'>
                      <span className='font-medium'>
                        {c.name || 'Computer'}
                      </span>{' '}
                      <span className='text-muted-foreground'>
                        refused {when(c.refused_at)}
                      </span>
                    </span>
                    <Button
                      size='sm'
                      variant='ghost'
                      disabled={busy}
                      aria-label={`Allow ${c.name || 'Computer'} to ask again`}
                      onClick={() =>
                        void act(() =>
                          request(path + '/refusals/' + c.device_id, 'DELETE')
                        )
                      }
                    >
                      Allow again
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {error && (
        <p role='alert' className='text-destructive'>
          {error}
        </p>
      )}
    </div>
  )
}

function LastResult({
  last,
  devices,
}: {
  last: NonNullable<Devices['last']>
  devices: Devices
}) {
  let text = ''
  if (last.state === 'failed')
    text =
      last.kind === 'devices'
        ? 'The last check did not finish. Check again in a minute.'
        : 'The last change did not finish. Check again, then try again.'
  else if (last.kind === 'device-auto') {
    const name = devices.devices.find((c) => c.id === last.approved)?.name
    text = last.approved
      ? `Connected: ${name || 'your computer'}.`
      : 'No single new computer asked in 10 minutes. Approve it below, or try again.'
  }
  if (!text) return null
  return <p className='text-muted-foreground'>{text}</p>
}

function Step({
  n,
  title,
  children,
}: {
  n: number
  title: string
  children: React.ReactNode
}) {
  return (
    <li className='flex gap-3 py-5 first:pt-0 last:pb-0 sm:gap-4'>
      <span
        aria-hidden
        className='flex size-7 shrink-0 items-center justify-center rounded-full border border-primary/25 bg-primary/10 font-number text-xs text-primary'
      >
        {n}
      </span>
      <div className='min-w-0 flex-1 space-y-3'>
        <p className='pt-0.5 text-base font-medium'>{title}</p>
        {children}
      </div>
    </li>
  )
}

// The Agents page opens this from the Create agent menu, beside Pair a
// Local Gateway.
export function ConnectComputerDialog({
  accounts,
  open,
  onOpenChange,
}: {
  accounts: AccountSummary[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const boxes = useQuery({
    queryKey: ['device-boxes', accounts.map((a) => a.id).join(',')],
    enabled: open,
    queryFn: async () => {
      const lists = await Promise.all(
        accounts.map(async (a) => {
          const r = await request<{ boxes: { id: string; label: string }[] }>(
            '/api/accounts/' + encodeURIComponent(a.id) + '/boxes'
          )
          return r.boxes.map((b): Box => ({
            ...b,
            account: a.id,
            role: a.role,
          }))
        })
      )
      return lists.flat()
    },
  })
  const [chosen, setChosen] = useState('')
  const list = boxes.data ?? []
  const selected = list.find((b) => b.id === chosen) ?? list[0]
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-h-[90dvh] gap-6 overflow-y-auto sm:max-w-2xl sm:p-8 [&>*]:min-w-0'>
        <DialogHeader className='text-start'>
          <DialogTitle className='flex items-center gap-2'>
            <Laptop className='size-5 text-primary' /> Connect a computer
          </DialogTitle>
          <DialogDescription>
            Your agent can then use this computer. Only an Owner or Admin
            approves another person's computer.
          </DialogDescription>
        </DialogHeader>
        {boxes.isError && (
          <p role='alert' className='text-sm text-destructive'>
            Could not load your agents.
          </p>
        )}
        {boxes.isSuccess && !selected && (
          <p className='text-sm text-muted-foreground'>
            You are not on an agent yet. An Owner or Admin can add you.
          </p>
        )}
        {list.length > 1 && selected && (
          <Select value={selected.id} onValueChange={setChosen}>
            <SelectTrigger aria-label='Agent' className='w-full'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {list.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {selected && <BoxDevices key={selected.id} box={selected} />}
      </DialogContent>
    </Dialog>
  )
}
