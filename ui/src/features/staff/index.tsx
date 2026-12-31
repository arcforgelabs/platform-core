import { useState } from 'react'
import { Outlet } from '@tanstack/react-router'
import { CreditCard, Monitor } from 'lucide-react'
import { useMe } from '@/lib/api'
import {
  type Adopted,
  type Adoption,
  HIGH_OUTCOME_UNKNOWN,
  useAdopt,
  useAdoptionState,
  useAdoptions,
  useComputerRequestState,
} from '@/lib/staff-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EmptyState } from '@/components/empty-state'
import { Page, QueryView } from '@/components/page'
import { AccountSearch, ActionError, CreateEmptyAccount } from './accounts'
import { BoxRequestForm, BoxRequestList } from './box-build-requests'
import { SupportPeople } from './support'

export function StaffLayout() {
  const me = useMe()
  if (me.data?.staff) return <Outlet />

  return (
    <Page title='Staff'>
      <QueryView query={me} what='Your staff session'>
        {() => (
          <p className='text-muted-foreground'>
            This page is for Arc Forge staff.
          </p>
        )}
      </QueryView>
    </Page>
  )
}

export function StaffAccounts() {
  const admin = useMe().data?.staffRole === 'admin'
  return (
    <Page title='Accounts' fluid>
      <div className='space-y-8'>
        {admin && <CreateEmptyAccount />}
        <AccountSearch />
        {admin && <SupportPeople />}
      </div>
    </Page>
  )
}

export function StaffProvisioning() {
  const admin = useMe().data?.staffRole === 'admin'
  const adoptions = useAdoptions()
  const [flow, setFlow] = useState('request')
  const request = useComputerRequestState()
  const purchase = useAdoptionState()
  const outcomes = {
    request: request?.data
      ? 'Request saved'
      : request?.error && 'Check request',
    purchase: purchase?.data
      ? 'Purchase linked'
      : purchase?.error && 'Check purchase',
  }
  return (
    <Page title='Provisioning' fluid>
      <div className='grid items-start gap-4 @4xl/content:grid-cols-[minmax(0,1.35fr)_minmax(18rem,1fr)]'>
        {admin && (
          <Tabs value={flow} onValueChange={setFlow} className='min-w-0 gap-4'>
            <TabsList
              aria-label='Provisioning options'
              className='grid h-auto w-full grid-cols-2 gap-2 bg-transparent p-0'
            >
              {provisioningOptions.map(({ id, label, detail, icon: Icon }) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  className='h-full items-start justify-start gap-2 rounded-xl border-border bg-card p-3 text-start whitespace-normal data-[state=active]:border-primary/60 data-[state=active]:bg-primary/10 sm:p-4 dark:data-[state=active]:border-primary/60 dark:data-[state=active]:bg-primary/10'
                >
                  <Icon aria-hidden='true' className='mt-0.5 text-primary' />
                  <span className='min-w-0'>
                    <span className='block font-semibold text-strong'>
                      {label}
                    </span>
                    <span className='mt-0.5 block text-xs font-normal text-muted-foreground'>
                      {detail}
                    </span>
                    <span
                      aria-live='polite'
                      className='block text-xs font-medium text-primary'
                    >
                      {id !== flow && outcomes[id]}
                    </span>
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent
              value='request'
              forceMount
              hidden={flow !== 'request'}
              className='space-y-4'
            >
              <BoxRequestForm />
              <section
                aria-labelledby='box-request-history'
                className='space-y-3 rounded-xl border bg-card p-4'
              >
                <h2
                  id='box-request-history'
                  className='font-semibold text-strong'
                >
                  Recent computer requests
                </h2>
                <BoxRequestList />
              </section>
            </TabsContent>
            <TabsContent
              value='purchase'
              forceMount
              hidden={flow !== 'purchase'}
            >
              <AdoptForm />
            </TabsContent>
          </Tabs>
        )}
        <div className='min-w-0'>
          <section
            aria-labelledby='purchase-history'
            className='space-y-3 rounded-xl border bg-card p-4'
          >
            <h2 id='purchase-history' className='font-semibold text-strong'>
              Linked purchases
            </h2>
            <QueryView query={adoptions} what='The list of linked purchases'>
              {(rows) => <AdoptionList rows={rows} />}
            </QueryView>
          </section>
        </div>
      </div>
    </Page>
  )
}

const provisioningOptions = [
  {
    id: 'request',
    label: 'Request a computer',
    detail: 'Without Stripe',
    icon: Monitor,
  },
  {
    id: 'purchase',
    label: 'Link a purchase',
    detail: 'With a Stripe subscription',
    icon: CreditCard,
  },
] as const

export function AdoptForm() {
  const adopt = useAdopt()
  const state = useAdoptionState()
  const [kind, setKind] = useState<'new' | 'existing'>('new')
  const error = state?.error?.message ?? ''
  return (
    <form
      className='space-y-4 rounded-xl border bg-card p-4 sm:p-5'
      onSubmit={(e) => {
        e.preventDefault()
        if (error === HIGH_OUTCOME_UNKNOWN) return
        const f = new FormData(e.currentTarget)
        const v = (k: string) => String(f.get(k) ?? '').trim()
        const base = {
          subscription_id: v('subscription_id'),
          sku: v('sku'),
          agent_name: v('agent_name'),
        }
        adopt(
          kind === 'new'
            ? { ...base, email: v('email'), account_name: v('account_name') }
            : { ...base, account_id: v('account_id') }
        )
      }}
    >
      <h2 className='font-semibold text-strong'>Purchase details</h2>
      <Field id='subscription_id' label='Stripe subscription ID' hint='sub_…' />
      <div className='grid gap-3 @4xl/content:grid-cols-2'>
        <Field id='sku' label='Product' defaultValue='team' />
        <Field id='agent_name' label='Agent name' defaultValue='Reef' />
      </div>
      <div
        className='flex flex-wrap gap-2 border-t pt-4'
        role='group'
        aria-label='Customer account'
      >
        <Button
          type='button'
          variant={kind === 'new' ? 'secondary' : 'outline'}
          aria-pressed={kind === 'new'}
          onClick={() => setKind('new')}
        >
          New customer
        </Button>
        <Button
          type='button'
          variant={kind === 'existing' ? 'secondary' : 'outline'}
          aria-pressed={kind === 'existing'}
          onClick={() => setKind('existing')}
        >
          Existing account
        </Button>
      </div>
      {kind === 'new' ? (
        <>
          <Field id='email' label='Customer email' type='email' />
          <Field id='account_name' label='Organisation name (the business)' />
          <p className='text-sm text-muted-foreground'>
            The customer gets a sign-in invite now. The computer is built after
            they join.
          </p>
        </>
      ) : (
        <Field id='account_id' label='Account ID' hint='c…' />
      )}
      <ActionError error={error} />
      <div className='border-t pt-4'>
        <Button
          type='submit'
          disabled={
            state?.status === 'pending' || error === HIGH_OUTCOME_UNKNOWN
          }
        >
          Link and build
        </Button>
      </div>
      {state?.data && <NextSteps done={state.data} />}
    </form>
  )
}

function Field({
  id,
  label,
  hint,
  type = 'text',
  defaultValue,
}: {
  id: string
  label: string
  hint?: string
  type?: string
  defaultValue?: string
}) {
  return (
    <div className='space-y-1'>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={id}
        type={type}
        placeholder={hint}
        defaultValue={defaultValue}
        required
      />
    </div>
  )
}

// The console key cannot write to Stripe, so these two values go in by
// hand in the Stripe dashboard. The runner builds only when both are set.
function NextSteps({ done }: { done: Adopted }) {
  return (
    <div role='status' className='space-y-2 rounded-lg bg-muted p-4 text-sm'>
      <p>
        Order <code>{done.order_id}</code> for account{' '}
        <code>{done.account_id}</code>. Now set in the Stripe dashboard:
      </p>
      <ul className='list-disc space-y-1 pl-5'>
        <li>
          Subscription <code>{done.stripe.subscription.id}</code>, metadata{' '}
          <code>order_id = {done.stripe.subscription.metadata.order_id}</code>
        </li>
        <li>
          Price <code>{done.stripe.price.id}</code>, metadata{' '}
          <code>sku = {done.stripe.price.metadata.sku}</code>
        </li>
      </ul>
    </div>
  )
}

function AdoptionList({ rows }: { rows: Adoption[] }) {
  if (rows.length === 0)
    return <EmptyState item='key' title='No linked purchases yet' />
  return (
    <ul className='divide-y text-sm'>
      {rows.map((r) => (
        <li key={r.order_id} className='space-y-1 py-3 first:pt-0 last:pb-0'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <p className='font-medium text-strong'>{r.agent_name || r.sku}</p>
            <Badge variant='outline' className='h-auto whitespace-normal'>
              {status(r)}
            </Badge>
          </div>
          <p className='text-muted-foreground'>
            Account <code>{r.account_id}</code> · {r.sku}
          </p>
          <p className='break-all text-muted-foreground'>
            <code>{r.subscription_id}</code>
          </p>
        </li>
      ))}
    </ul>
  )
}

function status(r: Adoption): string {
  if (r.state === 'built') return `Built ${r.box_id ?? ''}`.trim()
  if (r.state === 'halted') return 'Halted'
  if (r.state === 'building') return 'Building'
  if (!r.owner_joined) return 'Waiting for the customer to join'
  return 'Waiting for the Stripe link'
}
