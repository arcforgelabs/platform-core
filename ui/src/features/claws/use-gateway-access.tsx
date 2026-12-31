import {
  useIsMutating,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  localGatewayRequest,
  localGatewaysPath,
  localGatewaysQuery,
  type SelfHostedGateway,
} from '@/lib/local-gateways-api'
import { type states } from './agent-labels'

export function useGatewayAccess(
  gateway: SelfHostedGateway,
  status: keyof typeof states
) {
  const { account, id, remote } = gateway
  const path = `${localGatewaysPath(account)}/${encodeURIComponent(id)}`
  const client = useQueryClient()
  const mutationKey = ['gateway-access', account, id]
  const busy = useIsMutating({ mutationKey }) > 0
  const change = useMutation({
    mutationKey,
    mutationFn: (action: { enabled: boolean; revision: number }) =>
      localGatewayRequest(`${path}/remote`, 'PUT', action),
    onError: (error) => toast.error(error.message),
    onSettled: () =>
      client.invalidateQueries({
        queryKey: localGatewaysQuery(account).queryKey,
      }),
  })
  const previous = useMutationState({
    filters: { mutationKey, status: 'success' },
    select: (m) => m.state.variables as { revision: number } | undefined,
  })
  const canOpen =
    status === 'ready' &&
    remote?.canOpen === true &&
    !busy &&
    !previous.some((action) => !action || action.revision === remote.revision)
  const reconnect =
    gateway.owner && remote?.canManage && !remote.enabled && !busy
      ? () => change.mutate({ enabled: true, revision: remote.revision })
      : undefined
  return {
    path,
    change,
    busy,
    canOpen,
    reconnect,
  }
}
