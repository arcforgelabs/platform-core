import { useState, type ReactNode } from 'react'
import { kcSanitize } from 'keycloakify/lib/kcSanitize'
import { useIsPasswordRevealed } from 'keycloakify/tools/useIsPasswordRevealed'
import { useScript } from 'keycloakify/login/pages/Login.useScript'
import type { PageProps } from 'keycloakify/login/pages/PageProps'
import type { KcContext } from '../KcContext'
import type { I18n } from '../i18n'
import { input, lead, primaryButton, quietLink, secondaryButton } from '../ui'

type Props = PageProps<Extract<KcContext, { pageId: 'login.ftl' }>, I18n>

const webAuthnButtonId = 'authenticateWebAuthnButton'

// Keycloak owns the form and the available sign-in methods. Show the native
// form first and group the other methods below it.
export default function Login(props: Props) {
  const { kcContext, i18n, doUseDefaultCss, Template, classes } = props
  const {
    social,
    realm,
    url,
    usernameHidden,
    login,
    auth,
    registrationDisabled,
    messagesPerField,
    enableWebAuthnConditionalUI,
    authenticators,
  } = kcContext
  const { msg, msgStr } = i18n
  const [isSubmitting, setIsSubmitting] = useState(false)
  useScript({ webAuthnButtonId, kcContext, i18n })

  const providers = social?.providers ?? []
  const hasAlternatives = providers.length > 0 || enableWebAuthnConditionalUI
  const hasError = messagesPerField.existsError('username', 'password')
  const error = hasError ? (
    <span
      id='input-error'
      className='text-sm text-destructive'
      aria-live='polite'
      dangerouslySetInnerHTML={{
        __html: kcSanitize(messagesPerField.getFirstError('username', 'password')),
      }}
    />
  ) : null

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      doUseDefaultCss={doUseDefaultCss}
      classes={classes}
      displayMessage={!hasError}
      headerNode={msg('loginAccountTitle')}
      displayInfo={
        realm.password && realm.registrationAllowed && !registrationDisabled
      }
      infoNode={
        <span id='kc-registration'>
          {msg('noAccount')}{' '}
          <a href={url.registrationUrl} className='text-foreground underline-offset-4 hover:underline'>
            {msg('doRegister')}
          </a>
        </span>
      }
      socialProvidersNode={
        hasAlternatives && (
          <div id='kc-social-providers'>
            {realm.password && <Divider>or</Divider>}
            <ul className='flex flex-col gap-2'>
              {providers.map((p) => (
                <li key={p.alias} className='flex'>
                  <a
                    id={`social-${p.alias}`}
                    href={p.loginUrl}
                    className={secondaryButton}
                  >
                    {providerIcon(p.providerId)}
                    <span>
                      Continue with{' '}
                      <span dangerouslySetInnerHTML={{ __html: kcSanitize(p.displayName) }} />
                    </span>
                  </a>
                </li>
              ))}
              {enableWebAuthnConditionalUI && (
                <li className='flex'>
                  <button
                    id={webAuthnButtonId}
                    type='button'
                    className={secondaryButton}
                  >
                    <PasskeyIcon />
                    {msgStr('passkey-doAuthenticate')}
                  </button>
                </li>
              )}
            </ul>
          </div>
        )
      }
    >
      <p className={lead}>
        Use your Arc Forge account to continue.
      </p>

      {realm.password && (
        <form
          id='kc-form-login'
          onSubmit={() => {
            setIsSubmitting(true)
            return true
          }}
          action={url.loginAction}
          method='post'
          className='flex flex-col gap-4'
        >
          {!usernameHidden && (
            <div className='flex flex-col gap-2'>
              <label htmlFor='username' className='text-sm font-medium'>
                {!realm.loginWithEmailAllowed
                  ? msg('username')
                  : !realm.registrationEmailAsUsername
                    ? msg('usernameOrEmail')
                    : msg('email')}
              </label>
              <input
                id='username'
                className={input}
                name='username'
                defaultValue={login.username ?? ''}
                type='text'
                autoFocus={providers.length === 0}
                autoComplete={
                  enableWebAuthnConditionalUI ? 'username webauthn' : 'username'
                }
                aria-invalid={hasError}
              />
              {error}
            </div>
          )}

          <div className='flex flex-col gap-2'>
            <div className='flex items-center justify-between gap-2'>
              <label htmlFor='password' className='text-sm font-medium'>
                {msg('password')}
              </label>
              {realm.resetPasswordAllowed && (
                <a href={url.loginResetCredentialsUrl} className={quietLink}>
                  {msg('doForgotPassword')}
                </a>
              )}
            </div>
            <PasswordInput i18n={i18n} invalid={hasError} />
            {usernameHidden && error}
          </div>

          {realm.rememberMe && !usernameHidden && (
            <label className='inline-flex items-center gap-2 text-sm'>
              <input
                id='rememberMe'
                name='rememberMe'
                type='checkbox'
                defaultChecked={!!login.rememberMe}
                className='size-4 accent-primary'
              />
              {msg('rememberMe')}
            </label>
          )}

          <input
            type='hidden'
            id='id-hidden-input'
            name='credentialId'
            value={auth.selectedCredential}
          />
          <button
            id='kc-login'
            name='login'
            type='submit'
            disabled={isSubmitting}
            className={primaryButton}
          >
            {msgStr('doLogIn')}
          </button>
        </form>
      )}

      {enableWebAuthnConditionalUI && (
        <>
          <form id='webauth' action={url.loginAction} method='post'>
            <input type='hidden' id='clientDataJSON' name='clientDataJSON' />
            <input type='hidden' id='authenticatorData' name='authenticatorData' />
            <input type='hidden' id='signature' name='signature' />
            <input type='hidden' id='credentialId' name='credentialId' />
            <input type='hidden' id='userHandle' name='userHandle' />
            <input type='hidden' id='error' name='error' />
          </form>
          {authenticators !== undefined &&
            authenticators.authenticators.length !== 0 && (
              <form id='authn_select'>
                {authenticators.authenticators.map((a, i) => (
                  <input
                    key={i}
                    type='hidden'
                    name='authn_use_chk'
                    readOnly
                    value={a.credentialId}
                  />
                ))}
              </form>
            )}
        </>
      )}
    </Template>
  )
}

function Divider({ children }: { children: ReactNode }) {
  return (
    <div
      role='separator'
      className='my-5 flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border'
    >
      {children}
    </div>
  )
}

function PasswordInput({ i18n, invalid }: { i18n: I18n; invalid: boolean }) {
  const { msgStr } = i18n
  const { isPasswordRevealed, toggleIsPasswordRevealed } =
    useIsPasswordRevealed({ passwordInputId: 'password' })
  return (
    <div className='relative flex items-center'>
      <input
        id='password'
        className={`${input} pe-10`}
        name='password'
        type='password'
        autoComplete='current-password'
        aria-invalid={invalid}
      />
      <button
        type='button'
        className='absolute end-1 flex size-8 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground'
        aria-label={msgStr(isPasswordRevealed ? 'hidePassword' : 'showPassword')}
        aria-controls='password'
        onClick={toggleIsPasswordRevealed}
      >
        <i
          className={`af-icon ${isPasswordRevealed ? 'af-eye-off' : 'af-eye'}`}
          aria-hidden
        />
      </button>
    </div>
  )
}

// Brand marks for the providers we expect. Any other provider shows its
// name only. Colours follow each brand's own sign-in button rules
// (full-colour mark on a neutral button).
function providerIcon(providerId: string) {
  const props = { className: 'size-4 shrink-0', 'aria-hidden': true } as const
  switch (providerId) {
    case 'google':
      return (
        <svg viewBox='0 0 24 24' {...props}>
          <path fill='#4285F4' d='M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.8Z' />
          <path fill='#34A853' d='M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24Z' />
          <path fill='#FBBC05' d='M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1Z' />
          <path fill='#EA4335' d='M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9Z' />
        </svg>
      )
    case 'microsoft':
      return (
        <svg viewBox='0 0 24 24' {...props}>
          <path fill='#F25022' d='M1 1h10.5v10.5H1z' />
          <path fill='#7FBA00' d='M12.5 1H23v10.5H12.5z' />
          <path fill='#00A4EF' d='M1 12.5h10.5V23H1z' />
          <path fill='#FFB900' d='M12.5 12.5H23V23H12.5z' />
        </svg>
      )
    case 'github':
      return (
        <svg viewBox='0 0 24 24' fill='currentColor' {...props}>
          <path d='M12 .5a11.5 11.5 0 0 0-3.6 22.4c.6 .1 .8-.3 .8-.6v-2c-3.2 .7-3.9-1.5-3.9-1.5-.5-1.3-1.3-1.7-1.3-1.7-1-.7 .1-.7 .1-.7 1.2 .1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8 .4-1.3 .7-1.6-2.6-.3-5.3-1.3-5.3-5.7 0-1.3 .5-2.3 1.2-3.1-.1-.3-.5-1.5 .1-3.1 0 0 1-.3 3.2 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.2-1.2 3.2-1.2 .6 1.6 .2 2.8 .1 3.1 .8 .8 1.2 1.9 1.2 3.1 0 4.4-2.7 5.4-5.3 5.7 .4 .4 .8 1.1 .8 2.2v3.3c0 .3 .2 .7 .8 .6A11.5 11.5 0 0 0 12 .5Z' />
        </svg>
      )
    default:
      return null
  }
}

// The passkey mark: Primer Octicons `passkey-fill-16` (MIT, GitHub,
// @primer/octicons 19.42.0), copied path for path. A person with a key,
// the shape people know from GitHub's "Continue with passkey".
function PasskeyIcon() {
  return (
    <svg
      viewBox='0 0 16 16'
      fill='currentColor'
      className='size-4 shrink-0'
      aria-hidden
    >
      <path d='M2.743 4.757a3.757 3.757 0 1 1 5.851 3.119 5.991 5.991 0 0 1 2.15 1.383c.17.17.257.405.258.646.003.598.001 1.197 0 1.795L11 12.778v.721a.5.5 0 0 1-.5.5H1.221a.749.749 0 0 1-.714-.784 6.004 6.004 0 0 1 3.899-5.339 3.754 3.754 0 0 1-1.663-3.119Z' />
      <path d='M15.75 6.875c0 .874-.448 1.643-1.127 2.09a.265.265 0 0 0-.123.22v.59c0 .067-.026.13-.073.177l-.356.356a.125.125 0 0 0 0 .177l.356.356c.047.047.073.11.073.176v.231c0 .067-.026.13-.073.177l-.356.356a.125.125 0 0 0 0 .177l.356.356c.047.047.073.11.073.177v.287a.247.247 0 0 1-.065.168l-.8.88a.52.52 0 0 1-.77 0l-.8-.88a.247.247 0 0 1-.065-.168V9.185a.264.264 0 0 0-.123-.22 2.5 2.5 0 1 1 3.873-2.09ZM14 6.5a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Z' />
    </svg>
  )
}
