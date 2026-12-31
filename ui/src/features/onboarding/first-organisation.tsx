import { useContext, useEffect, useLayoutEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight, Building2, Check, MailOpen, RefreshCw } from 'lucide-react'
import { useMe, WRITE_OUTCOME_UNKNOWN } from '@/lib/api'
import { useCreateOrganisation } from '@/lib/create-organisation'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ArcForgeWordmark } from '@/components/arc-forge-wordmark'
import { SetupNavigation } from './setup-navigation'

function SetupSteps({ current }: { current: number }) {
  return (
    <ol aria-label='Setup steps' className='flex items-start'>
      {['Organisation', 'Email', 'Agent'].map((step, index) => (
        <li
          key={step}
          aria-current={index === current ? 'step' : undefined}
          className={cn(
            'relative flex flex-1 flex-col items-center gap-2 text-xs font-medium sm:text-sm',
            index === current ? 'text-foreground' : 'text-muted-foreground'
          )}
        >
          {index > 0 && (
            <span
              aria-hidden
              className={cn(
                'absolute end-[calc(50%+1.25rem)] top-3.5 h-px w-[calc(100%-2.5rem)]',
                index <= current ? 'bg-primary' : 'bg-border'
              )}
            />
          )}
          <span
            aria-hidden
            className={cn(
              'grid size-7 place-items-center rounded-full border text-xs font-semibold',
              index === current &&
                'border-primary bg-primary text-primary-foreground',
              index < current && 'border-primary bg-primary/10 text-foreground'
            )}
          >
            {index < current ? <Check className='size-4' /> : index + 1}
          </span>
          {step}
        </li>
      ))}
    </ol>
  )
}

export function FirstOrganisation({ invitation }: { invitation?: string }) {
  const navigate = useNavigate()
  const setSettingUp = useContext(SetupNavigation)
  useLayoutEffect(() => {
    setSettingUp?.(true)
    return () => setSettingUp?.(false)
  }, [setSettingUp])
  const [name, setName] = useState('')
  const [waiting, setWaiting] = useState(false)
  const { data: me, refetch, isFetching } = useMe()
  const client = useQueryClient()
  const create = useCreateOrganisation()
  const receiptKey = (id: string) => [
    'invitation-name',
    me?.uid ?? me?.email,
    id,
  ]
  const organisation = invitation
    ? client.getQueryData<string>(receiptKey(invitation))
    : create.data?.name
  const unknown = create.error?.message === WRITE_OUTCOME_UNKNOWN
  const checkEmail = Boolean(invitation || create.data || unknown)
  const title = checkEmail ? 'Check your email' : 'Create your organisation'
  const Icon = checkEmail ? MailOpen : Building2

  // Membership can change in another tab while the cached viewer is fresh.
  // Only the route's exact Owner check advances the customer to agent setup.
  useEffect(() => {
    if (!invitation) return
    const onReturn = () => {
      if (!document.hidden) void refetch({ cancelRefetch: false })
    }
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
    }
  }, [invitation, refetch])

  return (
    <>
      <ArcForgeWordmark
        aria-label='Arc Forge'
        className='mx-auto mt-8 h-7 w-auto shrink-0 text-strong'
      />
      <main
        id='content'
        className='flex flex-1 flex-col items-center px-4 py-8 sm:px-8'
      >
        <div className='my-auto w-full max-w-[28rem] space-y-6 sm:pb-12'>
          <SetupSteps current={Number(checkEmail)} />
          <div className='rounded-2xl border bg-card p-6 text-card-foreground shadow-sm sm:p-8'>
            <div className='mb-5 grid size-12 place-items-center rounded-xl bg-primary/10'>
              <Icon
                aria-hidden
                className='size-6 text-foreground'
                strokeWidth={1.6}
              />
            </div>
            <h1 className='mb-3 text-2xl font-semibold tracking-tight'>
              {title}
            </h1>
            {checkEmail ? (
              <div className='space-y-5 text-sm leading-relaxed'>
                {unknown ? (
                  <p role='alert'>
                    We couldn’t tell if your request went through. Check for an
                    invitation at{' '}
                    <strong className='wrap-anywhere'>{me?.email}</strong>. If
                    it arrived, open the link to finish setup.
                  </p>
                ) : (
                  <>
                    <p>
                      We sent{' '}
                      {organisation ? (
                        <>
                          an invitation for{' '}
                          <strong className='wrap-anywhere'>
                            {organisation}
                          </strong>
                        </>
                      ) : (
                        'an invitation'
                      )}{' '}
                      to <strong className='wrap-anywhere'>{me?.email}</strong>.
                    </p>
                    <p className='text-muted-foreground'>
                      Accept the invitation to become the owner. When you come
                      back, we’ll check automatically and open agent setup.
                    </p>
                    <div className='space-y-3 border-t pt-5'>
                      <Button
                        variant='outline'
                        className='h-11 w-full'
                        disabled={isFetching || !invitation}
                        onClick={async () => {
                          await refetch({ cancelRefetch: false })
                          setWaiting(true)
                        }}
                      >
                        <RefreshCw
                          aria-hidden
                          className={cn(
                            isFetching && 'motion-safe:animate-spin'
                          )}
                        />
                        {isFetching ? 'Checking…' : 'Check again'}
                      </Button>
                      <p
                        role='status'
                        className='text-center text-sm text-muted-foreground'
                      >
                        {isFetching
                          ? 'Checking your invitation…'
                          : waiting
                            ? 'Still waiting for confirmation. If you just accepted, try again in a moment.'
                            : 'Waiting for confirmation'}
                      </p>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <form
                className='space-y-5 text-sm leading-relaxed'
                onSubmit={(event) => {
                  event.preventDefault()
                  if (name.trim() && !create.isPending)
                    create.mutate(name.trim(), {
                      onSuccess: ({ id, name }) => {
                        client.setQueryData(receiptKey(id), name)
                        void navigate({
                          to: '/create-agent',
                          search: { account: id, invitation: id },
                          replace: true,
                        })
                      },
                    })
                }}
              >
                <p className='text-muted-foreground'>
                  This is where you’ll keep your agents. Working alone? You can
                  use your own name.
                </p>
                <div className='space-y-2'>
                  <Label htmlFor='organisation-name'>Organisation name</Label>
                  <Input
                    id='organisation-name'
                    className='h-11'
                    required
                    maxLength={60}
                    value={name}
                    disabled={create.isPending}
                    onChange={(event) => setName(event.target.value)}
                  />
                </div>
                <p className='text-muted-foreground'>
                  We’ll send an invitation to{' '}
                  <strong className='wrap-anywhere text-foreground'>
                    {me?.email}
                  </strong>
                  . You don’t need to choose a plan yet.
                </p>
                {create.error && (
                  <p role='alert' className='text-destructive'>
                    {create.error.message}
                  </p>
                )}
                <Button
                  type='submit'
                  className='h-11 w-full'
                  disabled={!name.trim() || create.isPending}
                >
                  {create.isPending ? 'Creating…' : 'Create organisation'}
                  {!create.isPending && <ArrowRight aria-hidden />}
                </Button>
              </form>
            )}
          </div>
        </div>
      </main>
    </>
  )
}
