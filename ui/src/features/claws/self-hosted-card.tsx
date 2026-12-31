import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import { Ellipsis, Unlink, Power } from 'lucide-react'
import { toast } from 'sonner'
import {
  localGatewayRequest,
  localGatewaysPath,
  localGatewaysQuery,
  type SelfHostedGateway,
} from '@/lib/local-gateways-api'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { type states } from './agent-labels'
import { AgentMenuItems, AgentMenuContent } from './agent-menu-items'
import { agentPress } from './agent-press'
import { AgentMenu, AgentCardFrame, Corner, artworkControl } from './claw-card'
import { useLocalPrimary } from './local-primary'
import { useGatewayAccess } from './use-gateway-access'

export function SelfHostedCard({
  selected = false,
  onDetails,
  gateway,
  status,
  row = false,
}: {
  selected?: boolean
  onDetails?: () => void
  gateway: SelfHostedGateway
  status: keyof typeof states
  row?: boolean
}) {
  const { account, name, id, remote } = gateway
  const { path, change, busy, canOpen, reconnect } = useGatewayAccess(
    gateway,
    status
  )
  const primary = useLocalPrimary(account)
  const claw = {
    name: id,
    account,
    label: name,
    url: path + '/open',
    primary: primary.id === id,
  }
  const power = gateway.owner && remote?.canManage && status !== 'updating'
  const actions = ((row && primary.available) || power) && (
    <Corner split={!row} at='end-4'>
      <AgentMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant='outline'
            size='icon'
            className={artworkControl + ' gallery-menu'}
            disabled={busy}
            aria-label={`More for ${name}`}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <AgentMenuContent>
          {row && (
            <AgentMenuItems
              pin={
                primary.available
                  ? () => {
                      if (primary.choose(id))
                        toast.success(
                          name + ' is now your primary agent in this browser.'
                        )
                      else toast.error('Could not save your Home preference.')
                    }
                  : undefined
              }
              pinned={claw.primary}
              more={power}
            />
          )}
          {power && (
            <>
              <DropdownMenuItem
                {...agentPress}
                className='agent-press'
                onSelect={() =>
                  change.mutate({
                    enabled: !remote.enabled,
                    revision: remote.revision,
                  })
                }
              >
                <Power />
                {remote.enabled ? 'Disconnect' : 'Reconnect'}
              </DropdownMenuItem>
            </>
          )}
        </AgentMenuContent>
      </AgentMenu>
    </Corner>
  )
  return (
    <>
      <AgentCardFrame
        selected={selected}
        onDetails={onDetails}
        claw={claw}
        layout={row ? 'row' : 'poster'}
        details
        placement={{
          status,
          lastSeen: remote?.lastSeen,

          connecting: change.isPending && change.variables.enabled,
          poweredDown:
            change.isSuccess &&
            !change.variables.enabled &&
            status === 'paused',
          disconnecting: change.isPending && !change.variables.enabled,
          restored:
            change.isSuccess && change.variables.enabled && status === 'ready',
          reconnect,
        }}
        canOpen={canOpen}
        actions={actions}
      />
    </>
  )
}

export function UnpairAgent({ gateway }: { gateway: SelfHostedGateway }) {
  const { account, id, name } = gateway
  const client = useQueryClient()
  const mutationKey = ['gateway-access', account, id]
  const busy = useIsMutating({ mutationKey }) > 0
  const unpair = useMutation({
    mutationKey,
    mutationFn: () =>
      localGatewayRequest(
        `${localGatewaysPath(account)}/${encodeURIComponent(id)}`,
        'DELETE'
      ),
    onError: (error) => toast.error(error.message),
    onSettled: () =>
      client.invalidateQueries({
        queryKey: localGatewaysQuery(account).queryKey,
      }),
  })
  if (!gateway.owner) return null
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant='outline'
          className='mt-5 w-full border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive'
          disabled={busy}
        >
          <Unlink />
          Unpair agent
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Unpair {name} from {gateway.accountName}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            This ends remote access and removes the pairing. The agent and its
            data stay on your computer. You’ll need to pair it again to add it
            back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className='bg-destructive text-white hover:bg-destructive/90'
            disabled={busy}
            onClick={() => unpair.mutate()}
          >
            Unpair
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
