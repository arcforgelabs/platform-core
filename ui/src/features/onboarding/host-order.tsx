import { type ComponentProps, type ReactNode, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMe } from '@/lib/api'
import { localGatewayRequest } from '@/lib/local-gateways-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LoadingItems } from '@/components/ui/skeleton'
import { CreateAgent } from '../gateways/create-agent'

type Form = ComponentProps<typeof CreateAgent>
type Catalog = Pick<Form, 'actorId' | 'source' | 'grantRevision'> & {
  enabled: true
  signIns?: Array<{ id: string; label: string; expiresAt: number }>
  computers: NonNullable<Form['computers']>
  pending: (NonNullable<Form['pending']> & { name: string }) | null
}

export function HostOrder({
  account,
  name,
  setName,
  children,
}: {
  account: string
  name: string
  setName: (next: string) => void
  children: ReactNode
}) {
  const [pairing, setPairing] = useState(false)
  const navigate = useNavigate()
  const enabled = useMe().data?.arcForgeHost === true
  const path = '/api/accounts/' + encodeURIComponent(account) + '/host-orders'
  const catalog = useQuery({
    enabled,
    queryKey: ['host-orders', path],
    queryFn: ({ signal }) =>
      localGatewayRequest<Catalog | { enabled: false }>(
        path,
        'GET',
        undefined,
        signal
      ),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  const confirmation = useMutation({
    mutationFn: ({ id, code }: { id: string; code: string }) =>
      localGatewayRequest(path, 'POST', {
        action: 'confirm-computer',
        id,
        code,
      }),
    onSuccess: async () => {
      await catalog.refetch({ throwOnError: true })
    },
    retry: false,
  })
  if (!enabled) return children
  if (catalog.data?.enabled === false) return children
  function renderOrder() {
    if (catalog.isPending)
      return <LoadingItems label='Checking your computers…' />
    if (catalog.isError)
      return (
        <>
          <p role='alert'>
            Could not check your computers.{' '}
            <Button variant='outline' onClick={() => void catalog.refetch()}>
              Try again
            </Button>
          </p>
        </>
      )
    const acknowledge = (orderId: string, revision: string) =>
      localGatewayRequest(path, 'POST', {
        action: 'acknowledge',
        orderId,
        revision,
      })
    const data = catalog.data
    if (!data.enabled) return null
    const { actorId, grantRevision, source, computers, pending } = data
    if (!computers.length && !pending && data.signIns?.length) return null
    if (!computers.length && !pending)
      return (
        <section className='space-y-3'>
          <h2>Arc Forge Host</h2>
          <p>
            No computer is ready. Check that Host is running and has enough
            space.
          </p>
          <Button onClick={() => void catalog.refetch()}>Check again</Button>
        </section>
      )
    return (
      <CreateAgent
        onDone={async (orderId, revision) => {
          await acknowledge(orderId, revision)
          await navigate({ to: '/agents' })
        }}
        accountId={account}
        actorId={actorId}
        grantRevision={grantRevision}
        source={source}
        name={pending?.name ?? name}
        onName={setName}
        offerId='local'
        eligible={[]}
        computers={computers}
        localOnly
        pending={pending}
        quote={(input) =>
          localGatewayRequest(path, 'POST', {
            action: 'quote',
            ...input,
            grantRevision,
            name,
          })
        }
        accept={async (orderId, revision) => {
          const result = await localGatewayRequest<
            Awaited<ReturnType<Form['accept']>>
          >(path, 'POST', {
            action: 'accept',
            orderId,
            revision,
          })
          return result
        }}
        status={async (orderId, revision) => {
          const result = await localGatewayRequest<
            Awaited<ReturnType<Form['status']>>
          >(path, 'POST', {
            action: 'status',
            orderId,
            revision,
          })
          if (result === 'expired-unaccepted' && pending) {
            setName(pending.name)
            await catalog.refetch({ throwOnError: true })
          }
          return result
        }}
      />
    )
  }
  return (
    <>
      {pairing && (
        <>
          <Button variant='outline' onClick={() => setPairing(false)}>
            {catalog.data?.enabled && catalog.data.pending
              ? 'Return to order'
              : 'Create a new Gateway'}
          </Button>
          {children}
        </>
      )}
      <div hidden={pairing} className='space-y-6'>
        {catalog.data?.enabled &&
          catalog.data.signIns?.map(({ id, label }) => (
            <section
              key={id}
              className='max-w-xl space-y-3 rounded-xl border bg-card p-5'
            >
              <h2 className='font-semibold'>Connect {label}</h2>
              <p className='text-sm'>
                Enter the code shown in Arc Forge Host on {label}. Connecting
                lets it receive Gateway orders for this account.
              </p>
              <form
                className='flex flex-wrap items-center gap-3'
                onSubmit={(event) => {
                  event.preventDefault()
                  const code = String(
                    new FormData(event.currentTarget).get('code')
                  )
                    .trim()
                    .toLowerCase()
                  confirmation.mutate({ id, code })
                }}
              >
                <Input
                  className='w-44'
                  name='code'
                  aria-label={`Host code for ${label}`}
                  placeholder='8-character code'
                  autoComplete='one-time-code'
                  required
                  maxLength={8}
                  pattern='[0-9a-fA-F]{8}'
                />
                <Button type='submit' disabled={confirmation.isPending}>
                  Connect {label}
                </Button>
              </form>
              {confirmation.isError && confirmation.variables?.id === id && (
                <p role='alert'>
                  Could not confirm this computer. Check the code in Host and
                  refresh this page.
                </p>
              )}
            </section>
          ))}
        {renderOrder()}
        <Button variant='link' onClick={() => setPairing(true)}>
          Connect an existing Gateway
        </Button>
      </div>
    </>
  )
}
