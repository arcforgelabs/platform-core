import { useEffect } from 'react'
import { kcSanitize } from 'keycloakify/lib/kcSanitize'
import { useInitialize } from 'keycloakify/login/Template.useInitialize'
import type { TemplateProps } from 'keycloakify/login/TemplateProps'
import { ArcForgeMark } from '../../../src/components/arc-forge-mark'
import type { KcContext } from './KcContext'
import type { I18n } from './i18n'
import { otherTabUrl } from './other-tab'

const alertTone = {
  success: 'border-emerald-500/40 bg-emerald-500/10',
  info: 'border-border bg-muted',
  warning: 'border-amber-500/40 bg-amber-500/10',
  error: 'border-destructive/50 bg-destructive/10 text-destructive',
}

// The page frame for every sign-in page: mark, card, message, footer.
// Based on keycloakify/login/Template (MIT), restyled for Arc Forge.
// The footer links wait for V1: the privacy and service status pages are
// not ready (15 Nov 2026). Turn them on in V1 by setting this to
// true.
const showFooterLinks = false
const footerLinks = showFooterLinks
  ? [
      { href: 'https://arcforge.au/privacy', label: 'Privacy' },
      { href: 'https://status.arcforge.au', label: 'Service status' },
    ]
  : []

export default function Template(props: TemplateProps<KcContext, I18n>) {
  const { kcContext, doUseDefaultCss } = props
  const { isReadyToRender } = useInitialize({
    kcContext: {
      ...kcContext,
      url: { ...kcContext.url, ssoLoginInOtherTabsUrl: otherTabUrl(kcContext) },
    },
    doUseDefaultCss,
  })
  return isReadyToRender ? <PageFrame {...props} /> : null
}

// Terminal recovery uses the same frame without Keycloak's session polling.
export function PageFrame(props: TemplateProps<KcContext, I18n>) {
  const {
    displayInfo = false,
    displayMessage = true,
    headerNode,
    socialProvidersNode = null,
    infoNode = null,
    documentTitle,
    kcContext,
    i18n,
    children,
  } = props

  const { msg, msgStr, currentLanguage, enabledLanguages } = i18n
  const { realm, auth, url, message, isAppInitiatedAction } = kcContext

  useEffect(() => {
    document.title = documentTitle ?? msgStr('loginTitle', realm.displayName)
  }, [documentTitle, msgStr, realm.displayName])

  const showUsername =
    auth !== undefined && auth.showUsername && !auth.showResetCredentials

  return (
    // Optical centre: the free space splits 2:3 above and below, so the
    // card sits a little above the middle, where the eye puts the centre.
    <div className='flex min-h-svh flex-col items-center bg-background px-4 text-foreground'>
      <div aria-hidden className='min-h-8 flex-[2]' />

      <main className='w-full max-w-sm rounded-xl border bg-card p-6 text-card-foreground shadow-sm sm:p-8'>
        {/* The top bar. After the email step, Back goes to the first step,
            where the person can use another account. The account name under
            the title only shows which account this is: it is not a control. */}
        <div
          className={`mb-6 flex items-center gap-3 ${showUsername ? 'justify-between border-b pb-4' : ''}`}
        >
          {showUsername && (
            <a
              id='reset-login'
              href={url.loginRestartFlowUrl}
              className='inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground'
            >
              <svg
                aria-hidden
                viewBox='0 0 24 24'
                className='size-4 shrink-0'
                fill='none'
                stroke='currentColor'
                strokeWidth='2'
                strokeLinecap='round'
                strokeLinejoin='round'
              >
                <path d='m15 18-6-6 6-6' />
              </svg>
              Back
            </a>
          )}
          <span className='flex items-center gap-2 text-sm font-semibold tracking-tight'>
            <ArcForgeMark aria-hidden className='size-6' />
            Arc Forge
          </span>
        </div>

        <header className='mb-6 flex flex-col items-start gap-3'>
          <h1 id='kc-page-title' className='text-xl font-semibold'>
            {headerNode}
          </h1>
          {showUsername && (
            <p className='flex max-w-full items-center gap-2 text-sm'>
              <span
                aria-hidden
                className='grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium uppercase'
              >
                {(auth.attemptedUsername ?? '').trim().charAt(0)}
              </span>
              <span id='kc-attempted-username' className='truncate'>
                {auth.attemptedUsername}
              </span>
            </p>
          )}
        </header>

        {displayMessage &&
          message !== undefined &&
          (message.type !== 'warning' || !isAppInitiatedAction) && (
            <div
              role={message.type === 'error' ? 'alert' : 'status'}
              className={`mb-4 rounded-md border px-3 py-2 text-sm ${alertTone[message.type]}`}
              dangerouslySetInnerHTML={{ __html: kcSanitize(message.summary) }}
            />
          )}

        <div id='kc-content'>{children}</div>

        {auth !== undefined && auth.showTryAnotherWayLink && (
          <form
            id='kc-select-try-another-way-form'
            action={url.loginAction}
            method='post'
            className='mt-4 text-center text-sm'
          >
            <input type='hidden' name='tryAnotherWay' value='on' />
            <button
              type='submit'
              id='try-another-way'
              className='text-muted-foreground underline-offset-4 hover:text-foreground hover:underline'
            >
              {msg('doTryAnotherWay')}
            </button>
          </form>
        )}

        {socialProvidersNode}

        {displayInfo && (
          <div
            id='kc-info'
            className='mt-6 text-center text-sm text-muted-foreground'
          >
            {infoNode}
          </div>
        )}
      </main>

      <footer className='mt-6 flex flex-col items-center gap-3 text-xs text-muted-foreground'>
        {footerLinks.length !== 0 && (
          <div className='flex gap-4'>
            {footerLinks.map(({ href, label }) => (
              <a key={href} href={href} className='hover:text-foreground'>
                {label}
              </a>
            ))}
          </div>
        )}
        {enabledLanguages.length > 1 && (
          <nav
            aria-label={msgStr('languages')}
            className='flex w-full max-w-sm flex-wrap justify-center gap-x-3 gap-y-1'
          >
            {enabledLanguages.map(({ languageTag, label, href }) => (
              <a
                key={languageTag}
                href={href}
                aria-current={
                  label === currentLanguage.label ? 'true' : undefined
                }
                className='hover:text-foreground aria-[current]:text-foreground'
              >
                {label}
              </a>
            ))}
          </nav>
        )}
      </footer>

      <div aria-hidden className='min-h-8 flex-[3]' />
    </div>
  )
}
