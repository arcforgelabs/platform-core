import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { type Claw, demo, sendJson } from '@/lib/api'

// A gateway report confirms the active name. A blank name requests the
// original inventory name.
export function useRename(claw: Claw) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (label: string) => {
      const saved = demo
        ? {
            label: label.trim() || claw.name,
            pending: false,
            platformOnly: true,
          }
        : await sendJson<{
            label: string
            pending: boolean
            platformOnly?: boolean
          }>('PUT', `/api/claws/${encodeURIComponent(claw.name)}/label`, {
            label: label.trim() || null,
          })
      client.setQueryData<Claw[]>(['claws'], (all) =>
        all?.map((c) =>
          c.name !== claw.name
            ? c
            : saved.pending
              ? { ...c, nameUpdate: { target: saved.label, state: 'pending' } }
              : { ...c, label: saved.label, nameUpdate: undefined }
        )
      )
      if (!demo) await client.invalidateQueries({ queryKey: ['claws'] })
      return saved
    },
    onSuccess: (saved) => {
      if (saved.pending) return
      toast.success(
        saved.platformOnly
          ? `Platform name saved as ${saved.label}.`
          : `Name saved as ${saved.label}.`
      )
    },
    onError: (e: Error) => toast.error(e.message),
  })
}
