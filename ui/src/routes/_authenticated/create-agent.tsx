import { useState, useContext } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Laptop, Cloud } from 'lucide-react'
import { useAccounts, useProducts } from '@/lib/accounts-api'
import { useMe } from '@/lib/api'
import { consolePreview } from '@/lib/console-preview'
import { Button } from '@/components/ui/button'
import { LoadingItems } from '@/components/ui/skeleton'
import { Header } from '@/components/layout/header'
import { useOrganisation } from '@/components/layout/use-organisation'
import { Personality } from '@/features/customize/template-browser'
import { AgentsPage } from '@/features/gateways/pilot'
import { BuyBox, PlanArt } from '@/features/onboarding/buy-box'
import { CloudAgent } from '@/features/onboarding/cloud-agent'
import { FirstOrganisation } from '@/features/onboarding/first-organisation'
import { HostOrder } from '@/features/onboarding/host-order'
import { LocalGateway } from '@/features/onboarding/local-gateway'
import { NewAgent, type Identity } from '@/features/onboarding/new-agent'
import { readPurchaseSelection } from '@/features/onboarding/purchase-intent'
import { TemplateContext } from '@/features/onboarding/template-draft'

export const Route = createFileRoute('/_authenticated/create-agent')({
  validateSearch: (
    search: Record<string, unknown>
  ): { account?: string; invitation?: string } => ({
    invitation:
      typeof search.invitation === 'string' &&
      /^c[0-9a-hjkmnp-tv-z]{5}$/.test(search.invitation)
        ? search.invitation
        : undefined,
    account: typeof search.account === 'string' ? search.account : undefined,
  }),
  component: function CreateAgent() {
    return <AgentSetup />
  },
})

function AgentSetup() {
  const { data: accounts, isError } = useAccounts()
  const { active, requested } = useOrganisation()
  const { invitation, account } = Route.useSearch()
  if (
    invitation &&
    account === invitation &&
    accounts &&
    active?.role !== 'owner'
  )
    return <FirstOrganisation invitation={invitation} />
  const message = isError
    ? 'Account unavailable.'
    : !accounts
      ? 'Loading accounts...'
      : (accounts.length || requested !== undefined) && active?.role !== 'owner'
        ? 'Only an account owner can create an agent.'
        : null
  if (message)
    return (
      <>
        <Header title='Create an agent' />
        <p role='status'>{message}</p>
      </>
    )
  // A previous first purchase still needs its original request and name.
  if (!active && !readPurchaseSelection(undefined)?.sku)
    return <FirstOrganisation />
  return <Setup key={active?.id} account={active?.id} name={active?.name} />
}
function Setup({ account, name }: { account?: string; name?: string }) {
  const [mode, setMode] = useState<'cloud' | 'local'>('cloud')
  const pending = useContext(TemplateContext)
  const navigate = useNavigate()
  const [returned] = useState(() =>
    pending.draft?.account === account ? pending.draft : null
  )
  const [draft, save] = useState<Identity>(
    returned?.review ?? { name: '', avatar: '' }
  )
  const [resume, setResume] = useState(returned?.identity)
  const [review, openReview] = useState(false)
  const [agentName, setAgentName] = useState(
    () => readPurchaseSelection(account)?.agentName ?? ''
  )
  const me = useMe().data
  const payg = me?.payAsYouGo || me?.localStaging
  const fresh = account && !readPurchaseSelection(account)?.sku
  const orders = useProducts(account, !!payg && !!fresh && !me?.localStaging)
  if (payg && fresh && !me?.localStaging && orders.isPending)
    return <LoadingItems label='Checking existing orders' count={2} />
  const credit = orders.data?.credit
  const prepaid = orders.data?.prepaid
  const existing =
    payg &&
    ((credit && ['requested', 'claimed'].includes(credit.state)) ||
      (prepaid && !['offer', 'expired'].includes(prepaid.state)))
  const showFunding =
    account &&
    !existing &&
    (consolePreview || payg) &&
    (fresh || returned?.identity.template)
  if (showFunding && !review)
    return (
      <>
        <AgentsPage />
        <NewAgent
          onCancelEdit={() => {
            setResume(undefined)
            openReview(true)
          }}
          initial={resume ?? draft}
          editing={!!draft.name}
          onBrowse={(identity) => {
            pending.save({ account, identity, review: draft })
            void navigate({
              to: '/customize',
              search: { section: 'templates', account },
              replace: true,
            })
          }}
          onReview={(next) => {
            setResume(undefined)
            save(next)
            openReview(true)
          }}
        />
      </>
    )
  const local = (
    <div role='group' aria-label='Gateway hosting' className='flex gap-1'>
      {(['cloud', 'local'] as const).map((kind) => (
        <Button
          key={kind}
          type='button'
          size='sm'
          variant={mode === kind ? 'default' : 'outline'}
          aria-pressed={mode === kind}
          onClick={() => setMode(kind)}
        >
          {kind === 'cloud' ? (
            <>
              <Cloud />
              Cloud
            </>
          ) : (
            <>
              <Laptop />
              Local
            </>
          )}
        </Button>
      ))}
    </div>
  )
  return (
    <>
      <Header title='Create an agent' />
      <main
        id='content'
        className='mx-auto w-full max-w-5xl px-5 py-7 md:px-10'
      >
        <div className='flex flex-wrap items-center justify-between gap-4'>
          <h1 className='console-page-title text-2xl font-semibold tracking-tight'>
            Create an agent
          </h1>
          {local}
        </div>
        <div hidden={mode !== 'cloud'}>
          {account && showFunding ? (
            <CloudAgent
              key={account}
              account={account}
              name={name}
              payg={payg}
              draft={draft}
              templateReview={
                draft.template && (
                  <TemplateReview account={account} draft={draft} />
                )
              }
              edit={() => openReview(false)}
            />
          ) : (
            <BuyBox
              account={account}
              agentName={agentName}
              setAgentName={setAgentName}
            />
          )}
        </div>
        {mode === 'local' && (
          <div className='mt-7 space-y-6'>
            {showFunding && draft.template ? (
              <p>
                Templates currently require Cloud. Choose a blank agent to
                connect an existing Gateway.
              </p>
            ) : account ? (
              <HostOrder
                account={account}
                name={showFunding ? draft.name : agentName}
                setName={
                  showFunding
                    ? (name) => save({ ...draft, name })
                    : setAgentName
                }
              >
                {payg ? (
                  <section className='flex items-start gap-4 rounded-2xl border bg-card p-6'>
                    <Laptop className='size-7 shrink-0' />
                    <div>
                      <h2 className='font-semibold'>Windows PC · x64</h2>
                      <p className='mt-2 text-sm text-muted-foreground'>
                        Open Arc Forge Host on your Windows PC and sign in to
                        this organisation. Only supported Windows devices can
                        host a local agent.
                      </p>
                      {!me?.arcForgeHost && (
                        <p role='status' className='mt-3 text-sm'>
                          Host enrolment isn’t enabled for this account yet.
                        </p>
                      )}
                    </div>
                  </section>
                ) : (
                  <>
                    {' '}
                    <div className='flex items-start gap-4 rounded-xl border bg-card p-5'>
                      <div className='hidden sm:block'>
                        <PlanArt art='local' />
                      </div>
                      <div className='flex-1'>
                        <h2 className='font-medium'>Use your computer</h2>
                        <p className='mt-1 text-sm text-muted-foreground'>
                          Connect an existing Gateway to Agents. On a shared
                          computer, give each Gateway its own Linux virtual
                          machine or container with a separate network, private
                          storage and connector key. Separate Linux users alone
                          can still reach the same Gateway.
                        </p>
                      </div>
                    </div>
                    <LocalGateway
                      account={account}
                      accountName={name ?? 'account'}
                      name={showFunding ? draft.name : agentName}
                      setName={
                        showFunding
                          ? (name) => save({ ...draft, name })
                          : setAgentName
                      }
                    />
                  </>
                )}
              </HostOrder>
            ) : (
              <p>An Arc Forge account owner can pair a Local Gateway.</p>
            )}
          </div>
        )}
      </main>
    </>
  )
}

function TemplateReview({
  account,
  draft,
}: {
  account: string
  draft: Identity
}) {
  const pending = useContext(TemplateContext)
  const navigate = useNavigate()
  const client = useQueryClient()
  const [requestId] = useState(() => crypto.randomUUID())
  const release = draft.template!
  const create = useMutation({
    mutationFn: async () => {
      const response = await fetch(
        '/api/accounts/' + account + '/template-agents',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId,
            name: draft.name,
            avatar: draft.avatar,
            template: release.id,
            version: release.version,
          }),
        }
      )
      if (!response.ok) throw Error()
      const { agent } = await response.json()
      if (typeof agent !== 'string') throw Error()
      return agent
    },
    onSuccess: async (agent) => {
      await Promise.all(
        ['claws', 'customize-agents', 'me'].map((key) =>
          client.invalidateQueries({ queryKey: [key] })
        )
      )
      pending.save()
      await navigate({
        to: '/customize',
        search: { account, agent, section: 'settings' },
        replace: true,
      })
    },
  })
  return (
    <section className='grid gap-5'>
      <h2 className='font-semibold'>
        {release.name}{' '}
        <span className='text-sm text-muted-foreground'>
          v{release.version}
        </span>
      </h2>
      <p className='text-sm'>{release.summary}</p>
      {release.soul && (
        <Personality text={release.soul} summary={release.summary} />
      )}
      {release.dependencies?.map((d) => (
        <div
          key={d.kind + d.label}
          className='flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-sm'
        >
          <span className='text-muted-foreground capitalize'>{d.kind}</span>
          <span>
            {d.label} {d.version}
          </span>
        </div>
      ))}
      {create.isError && (
        <p role='alert'>
          Could not apply this template. Check the selected release and try
          again.
        </p>
      )}
      <Button
        className='justify-self-end'
        disabled={create.isPending || create.isSuccess}
        onClick={() => create.mutate()}
      >
        Create agent
      </Button>
    </section>
  )
}
