import { useMutation } from '@tanstack/react-query'
import { sendJson, WRITE_OUTCOME_UNKNOWN } from './api'

// The invitation always goes to the signed-in person. A pending invitation
// is not proof of membership. Only /api/me can confirm access.
export function useCreateOrganisation() {
  return useMutation({
    mutationFn: async (accountName: string) => {
      const result = await sendJson<{
        id: string
        name: string
        pending: boolean
      }>('POST', '/api/accounts', { name: accountName }).catch(
        (error: unknown) => {
          if (error instanceof TypeError) throw new Error(WRITE_OUTCOME_UNKNOWN)
          throw error
        }
      )
      if (
        typeof result?.id !== 'string' ||
        !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(result.id) ||
        typeof result.name !== 'string' ||
        !result.name ||
        result.pending !== true
      )
        throw new Error(WRITE_OUTCOME_UNKNOWN)
      return result
    },
  })
}
