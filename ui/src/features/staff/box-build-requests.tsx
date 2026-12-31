import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getJson } from '@/lib/api'
import {
  computerRequestsKey,
  type ComputerRequest,
  type StaffAccountRef,
  useComputerRequestState,
  useStaffAccount,
  useSubmitComputerRequest,
} from '@/lib/staff-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
  ProvisioningAccountPicker,
  ProvisioningPicker,
} from './provisioning-picker'

const statusLabels = {
  awaiting_review: 'Awaiting review',
  building: 'Building',
  needs_attention: 'Needs attention',
  ready: 'Ready',
}

// The request route applies the same rule to the trimmed name.
const agentName = /^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$/

export function BoxRequestForm() {
  const state = useComputerRequestState()
  const pending = state?.status === 'pending'
  const submit = useSubmitComputerRequest()
  const [account, setAccount] = useState<StaffAccountRef | null>(null)
  const [ownerId, setOwnerId] = useState<string>()
  const [name, setName] = useState('')
  const details = useStaffAccount(account?.id ?? null)
  const owners = details.isError
    ? []
    : (details.data?.members ?? [])
        .filter((member) => member.role === 'owner')
        .map((member) => ({
          id: member.uid,
          name: member.name || member.email,
          detail: member.email,
        }))
  const owner =
    owners.find((member) => member.id === ownerId) ??
    (owners.length === 1 ? owners[0] : undefined)
  const validName = agentName.test(name.trim())
  const ownerPlaceholder = !account
    ? 'Select an account first'
    : details.isPending
      ? 'Loading owners…'
      : details.isError
        ? 'Could not load owners'
        : owners.length
          ? 'Select an owner'
          : 'No owners on this account'

  return (
    <form
      className='space-y-4 rounded-xl border bg-card p-4 sm:p-5'
      onSubmit={(event) => {
        event.preventDefault()
        if (pending || !account || !owner || !validName) return
        submit({
          account: account.id,
          recipient: owner.id,
          agent_name: name.trim(),
        })
      }}
    >
      <div className='space-y-1'>
        <h2 className='font-semibold text-strong'>Computer details</h2>
        <p className='text-sm text-muted-foreground'>
          Request a standard computer for an existing account. Deployment and
          spend approval follow separately.
        </p>
      </div>
      <fieldset
        className='grid gap-3 @4xl/content:grid-cols-2'
        disabled={pending}
      >
        <ProvisioningAccountPicker
          selected={account}
          onSelect={(next) => {
            if (next.id !== account?.id) setOwnerId(undefined)
            setAccount(next)
          }}
        />
        <ProvisioningPicker
          key={account?.id}
          label='Account owner'
          placeholder={ownerPlaceholder}
          searchLabel='Search owners by name or email'
          options={owners}
          selected={owner}
          disabled={owners.length === 0}
          onSelect={(choice) => setOwnerId(choice.id)}
        />
        <div className='space-y-1.5 @4xl/content:col-span-2'>
          <Label htmlFor='request-agent-name'>New agent name</Label>
          <Input
            id='request-agent-name'
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={40}
            aria-invalid={!!name && !validName}
            aria-describedby={
              name && !validName ? 'request-agent-name-hint' : undefined
            }
            required
          />
          {name && !validName && (
            <p
              id='request-agent-name-hint'
              className='text-sm text-muted-foreground'
            >
              Use letters, numbers, spaces or dashes. Start and end with a
              letter or number.
            </p>
          )}
        </div>
        <div className='border-t pt-4 @4xl/content:col-span-2'>
          <Button
            type='submit'
            disabled={pending || !account || !owner || !validName}
          >
            Submit request
          </Button>
        </div>
      </fieldset>
      {state?.error && (
        <p role='alert' className='text-destructive'>
          {state.error.message}
        </p>
      )}
      {state?.data && (
        <p role='status' className='text-sm'>
          Request saved for review. Deployment requires separate approval.
        </p>
      )}
    </form>
  )
}

export function BoxRequestList() {
  const requests = useQuery({
    queryKey: computerRequestsKey,
    refetchInterval: 15_000,
    queryFn: () =>
      getJson<{ requests: ComputerRequest[] }>('/api/staff/box-build-requests'),
  })

  if (requests.isPending) return <Skeleton className='h-14' />
  const rows = requests.data?.requests

  return (
    <>
      {requests.isError && (
        <p role='alert' className='text-sm text-destructive'>
          {rows
            ? 'Could not refresh computer requests. Showing the last check.'
            : 'Could not load computer requests.'}
        </p>
      )}
      {rows?.length === 0 && (
        <p className='text-sm text-muted-foreground'>
          No computer requests yet.
        </p>
      )}
      {!!rows?.length && (
        <ul className='divide-y text-sm'>
          {rows.map((row) => (
            <li key={row.id} className='space-y-1 py-3 first:pt-0 last:pb-0'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <p className='font-medium text-strong'>{row.agent_name}</p>
                <Badge variant='outline'>{statusLabels[row.status]}</Badge>
              </div>
              <p className='text-muted-foreground'>
                Account <code>{row.account}</code>
                {row.box_id && (
                  <>
                    {' '}
                    · Computer ID <code>{row.box_id}</code>
                  </>
                )}
              </p>
              <details className='text-xs text-muted-foreground'>
                <summary className='w-fit cursor-pointer'>
                  Request details
                </summary>
                <dl className='mt-2 space-y-1 break-all'>
                  <div>
                    <dt className='inline'>Request </dt>
                    <dd className='inline font-mono'>{row.id}</dd>
                  </div>
                  <div>
                    <dt className='inline'>Account owner </dt>
                    <dd className='inline font-mono'>{row.recipient}</dd>
                  </div>
                </dl>
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
