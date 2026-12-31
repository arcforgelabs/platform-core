import { useCallback } from 'react'
import { getRouteApi } from '@tanstack/react-router'
import { ChevronRight, Unlink } from 'lucide-react'
import { toast } from 'sonner'
import {
  type MeAccount,
  actionUrl,
  useSignOutDevice,
  useUnlink,
} from '@/lib/me-account-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { AccountPage, Go, Part, Row, shown, when } from '../components/account'

const route = getRouteApi('/_authenticated/settings/security')

// Everything the stock Keycloak account page had for signing in, in the
// console (16 Nov 2026). Your name and email are under General
// (25 Nov 2026).

function Methods({
  list,
  type,
  added,
  none,
  add,
}: {
  list: MeAccount['methods']
  type: string
  added: string
  none: string
  add: { key: string; label: string }
}) {
  const mine = list.filter((m) => m.type === type)
  return (
    <>
      {mine.length === 0 && <Row title={none} />}
      {mine.map((m) => (
        <Row
          key={m.id}
          title={m.label || added}
          detail={m.created ? `Added ${when(m.created)}` : undefined}
        >
          {list.some(
            (other) =>
              other.id !== m.id &&
              ['password', 'webauthn-passwordless'].includes(other.type)
          ) && (
            <Go href={actionUrl({ remove: m.id })} variant='destructive'>
              Remove
            </Go>
          )}
        </Row>
      ))}
      {(mine.length === 0 || type.startsWith('webauthn')) && (
        <Row title=''>
          <Go href={actionUrl({ add: add.key })}>{add.label}</Go>
        </Row>
      )}
    </>
  )
}

function Disclosure({
  title,
  count,
  children,
}: {
  title: string
  count: number
  children: React.ReactNode
}) {
  return (
    <details className='group'>
      <summary className='flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-md text-sm font-medium hover:text-primary focus-visible:ring-2 focus-visible:ring-ring'>
        <span>{title}</span>
        <span className='ms-auto text-muted-foreground'>{count}</span>
        <ChevronRight
          aria-hidden='true'
          className='size-4 text-muted-foreground group-open:rotate-90'
        />
      </summary>
      <div className='divide-y border-t'>{children}</div>
    </details>
  )
}
function Account({ a }: { a: MeAccount }) {
  const signOut = useSignOutDevice()
  const unlink = useUnlink()
  const password = a.methods.find((m) => m.type === 'password')
  const recovery = a.methods.find((m) => m.type === 'recovery-authn-codes')

  return (
    <div className='space-y-4'>
      {a.localStaging && (
        <p className='rounded-xl border border-warn/25 bg-warn/5 px-4 py-3 text-sm'>
          <strong>Local simulation</strong> · Changes reset when staging
          restarts. Your real sign-in stays the same.
        </p>
      )}
      <Part title='How you log in'>
        <Row
          title={password ? 'Password' : 'No password'}
          detail={
            password?.created ? `Set ${when(password.created)}` : undefined
          }
        >
          <Go href={actionUrl({ add: 'password' })}>
            {password ? 'Change password' : 'Set a password'}
          </Go>
        </Row>
      </Part>

      <Part
        title='Passkeys'
        desc='Sign in with your fingerprint, face or device PIN, with no password.'
      >
        <Methods
          list={a.methods}
          type='webauthn-passwordless'
          added='Passkey'
          none='No passkey yet.'
          add={{ key: 'passkey', label: 'Add a passkey' }}
        />
      </Part>

      <Part
        title='Two-step sign-in'
        desc='Verify your identity with an authenticator app or security key.'
      >
        <Methods
          list={a.methods}
          type='otp'
          added='Code app'
          none='No code app.'
          add={{ key: 'code-app', label: 'Set up a code app' }}
        />
        <Methods
          list={a.methods}
          type='webauthn'
          added='Security key'
          none='No security key.'
          add={{ key: 'security-key', label: 'Add a security key' }}
        />
        <Row
          title='Recovery codes'
          detail={
            recovery
              ? `Made ${when(recovery.created)}. Each code works once.`
              : 'Codes you keep safe, for when your other steps are lost.'
          }
        >
          {recovery &&
            a.methods.some(
              (m) => m.type === 'password' || m.type === 'webauthn-passwordless'
            ) && (
              <Go
                href={actionUrl({ remove: recovery.id })}
                variant='destructive'
              >
                Remove
              </Go>
            )}
          <Go href={actionUrl({ add: 'recovery-codes' })}>
            {recovery ? 'New codes' : 'Set up'}
          </Go>
        </Row>
      </Part>

      <Part
        title='Sessions'
        desc='Where you are signed in. Sign out a device you do not know.'
      >
        <Disclosure title='Active sessions' count={a.sessions.length}>
          {!a.sessions.length && <Row title='No sessions to show.' />}
          {a.sessions.map((s) => (
            <Row
              key={s.id}
              title={s.device || 'Unknown device'}
              detail={[
                s.ip,
                s.lastAccess ? `Last used ${when(s.lastAccess)}` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              {s.current ? (
                <Badge variant='secondary'>This device</Badge>
              ) : (
                <Button
                  size='sm'
                  variant='outline'
                  disabled={signOut.isPending}
                  onClick={() =>
                    window.confirm(
                      'Sign out ' + (s.device || 'this device') + '?'
                    ) &&
                    signOut.mutate(s.id, {
                      onSuccess: () => toast.success('Signed out.'),
                      onError: () => toast.error(shown.error),
                    })
                  }
                >
                  Sign out
                </Button>
              )}
            </Row>
          ))}
        </Disclosure>
      </Part>

      <Part
        title='Linked accounts'
        desc='Manage other ways to sign in to your account.'
      >
        <Disclosure
          title='Sign-in providers'
          count={a.linked.filter((l) => l.connected).length}
        >
          {!a.linked.length && <Row title='No linked accounts available.' />}
          {a.linked.map((l) => (
            <Row
              key={l.alias}
              title={l.name}
              detail={l.connected ? l.username || 'Linked' : 'Not linked'}
            >
              {l.connected ? (
                a.methods.some(
                  (m) =>
                    m.type === 'password' || m.type === 'webauthn-passwordless'
                ) && (
                  <Button
                    size='sm'
                    variant='outline'
                    disabled={unlink.isPending}
                    onClick={() =>
                      window.confirm('Unlink ' + l.name + '?') &&
                      unlink.mutate(l.alias, {
                        onSuccess: () => toast.success(`${l.name} unlinked.`),
                        onError: () => toast.error(shown.error),
                      })
                    }
                  >
                    <Unlink />
                    Unlink
                  </Button>
                )
              ) : (
                <Go href={actionUrl({ link: l.alias })}>Link</Go>
              )}
            </Row>
          ))}
        </Disclosure>
      </Part>
      <Part title='Access grants'>
        <Row
          title='Temporary SSH access'
          detail='Review time-limited access for Arc Forge support.'
        >
          <Go href='/settings/agents'>Manage</Go>
        </Row>
      </Part>
    </div>
  )
}

export function SettingsSecurity() {
  const { done } = route.useSearch()
  const navigate = route.useNavigate()
  const clearDone = useCallback(
    () => void navigate({ search: {}, replace: true }),
    [navigate]
  )
  return (
    <AccountPage
      title='Security and login'
      description='Manage how you sign in and review your active sessions.'
      done={done}
      clearDone={clearDone}
    >
      {(a) => <Account a={a} />}
    </AccountPage>
  )
}
