import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, demo, sendJson } from './api'
import { type ClawBackups } from './console-api'

// Stop a schedule or request an export. The Worker
// (worker/routes/backups.ts) only records the ask; the gateway's backup
// runner runs the stock OpenClaw backup command on the claw and reports
// back. Demo mode changes the cached list instead.
type Client = ReturnType<typeof useQueryClient>
type Asked = { request: string; state: 'queued' }

function update(
  client: Client,
  claw: string,
  change: (b: ClawBackups) => ClawBackups
) {
  client.setQueryData<ClawBackups[]>(['backups'], (all) =>
    (all ?? []).map((b) => (b.claw === claw ? change(b) : b))
  )
}

// Live: record the ask, then read the list again so the page shows the job.
function live(client: Client) {
  return {
    onSettled: () => client.invalidateQueries({ queryKey: ['backups'] }),
  }
}

const path = (claw: string, rest = '') =>
  `/api/backups/${encodeURIComponent(claw)}${rest}`

// Stopping an existing schedule remains available.
export function useSetBackups() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ claw, on }: { claw: string; on: false }) => {
      if (!demo) return sendJson<Asked>('POST', path(claw), { on })
      update(client, claw, (b) => ({ ...b, state: 'off' }))
    },
    ...live(client),
  })
}

// Export: a fresh plain archive of the claw as it is now (stock `openclaw
// backup create`), on every plan, whether backups are on or off. Box keys
// stay on the box. When the runner is done, the Backups page shows a
// download link that works for one day.
export function useExportClaw() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (claw: string) => {
      if (!demo)
        return sendJson<Asked>(
          'POST',
          `/api/claws/${encodeURIComponent(claw)}/export`
        )
      update(client, claw, (b) => ({
        ...b,
        export: { id: 'demo', state: 'queued', at: new Date().toISOString() },
      }))
    },
    ...live(client),
  })
}

// Update OpenClaw: stock `openclaw update` on the box, on its own update
// channel, then the box's settings again. A box job like a backup, so it
// waits for a running backup and the Backups list shows its state.
export function useUpdateClaw() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (claw: string) => {
      if (!demo)
        return sendJson<Asked>(
          'POST',
          `/api/claws/${encodeURIComponent(claw)}/update`
        )
      update(client, claw, (b) => ({
        ...b,
        update: { state: 'queued', at: new Date().toISOString() },
      }))
    },
    ...live(client),
  })
}

export const exportLink = (claw: string, request: string) =>
  `/api/claws/${encodeURIComponent(claw)}/export/${encodeURIComponent(request)}`

// Import (V0): one archive made by stock `openclaw backup create` on another
// machine. Its agent replaces this claw's agent, after a safety backup. The
// browser sends the file in parts of the size the Worker names
// (worker/routes/backups.ts), then the gateway's backup runner does the job.
type Started = { request: string; upload: string; part_bytes: number }

export const importPath = (claw: string, rest = '') =>
  `/api/claws/${encodeURIComponent(claw)}/import${rest}`

export function useImportClaw() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({
      claw,
      file,
      onProgress,
    }: {
      claw: string
      file: File
      onProgress?: (sent: number) => void
    }) => {
      if (demo) {
        update(client, claw, (b) => ({
          ...b,
          import: { id: 'demo', state: 'queued', at: new Date().toISOString() },
        }))
        return
      }
      const start = await sendJson<Started>('POST', importPath(claw), {
        bytes: file.size,
      })
      const parts: { part: number; etag: string }[] = []
      for (let at = 0, n = 1; at < file.size; at += start.part_bytes, n++) {
        const chunk = file.slice(at, at + start.part_bytes)
        const res = await fetch(
          importPath(
            claw,
            `/${start.request}/${n}?upload=${encodeURIComponent(start.upload)}`
          ),
          {
            method: 'PUT',
            credentials: 'same-origin',
            headers: {
              accept: 'application/json',
              'content-type': 'application/octet-stream',
            },
            body: chunk,
          }
        )
        const data = (await res.json().catch(() => ({}))) as {
          etag?: string
          error?: string
        }
        if (!res.ok || !data.etag) {
          const e = new ApiError(res.status)
          if (data.error) e.message = data.error
          throw e
        }
        parts.push({ part: n, etag: data.etag })
        onProgress?.(Math.min(file.size, at + chunk.size))
      }
      return sendJson<Asked>(
        'POST',
        importPath(claw, `/${start.request}/done`),
        {
          upload: start.upload,
          parts,
        }
      )
    },
    ...live(client),
  })
}
