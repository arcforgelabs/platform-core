import { Suspense, lazy } from 'react'
import type { ClassKey } from 'keycloakify/login'
import DefaultPage from 'keycloakify/login/DefaultPage'
import type { KcContext } from './KcContext'
import Template, { PageFrame } from './Template'
import { useI18n } from './i18n'
import { lead, primaryButton } from './ui'

const Login = lazy(() => import('./pages/Login'))
const LoginConfigTotp = lazy(() => import('./pages/LoginConfigTotp'))
const LoginOtp = lazy(() => import('./pages/LoginOtp'))
const LoginRecoveryAuthnCodeConfig = lazy(
  () => import('./pages/LoginRecoveryAuthnCodeConfig')
)
const LoginRecoveryAuthnCodeInput = lazy(
  () => import('./pages/LoginRecoveryAuthnCodeInput')
)
const LoginResetPassword = lazy(() => import('./pages/LoginResetPassword'))
const LoginVerifyEmail = lazy(() => import('./pages/LoginVerifyEmail'))
const Register = lazy(() => import('./pages/Register'))
const SelectAuthenticator = lazy(() => import('./pages/SelectAuthenticator'))
const SelectOrganization = lazy(() => import('./pages/SelectOrganization'))
const WebauthnAuthenticate = lazy(() => import('./pages/WebauthnAuthenticate'))
const WebauthnRegister = lazy(() => import('./pages/WebauthnRegister'))
const UserProfileFormFields = lazy(
  () => import('keycloakify/login/UserProfileFormFields')
)

// Pages use Keycloakify's own page logic (passkeys, organisations and so
// on) with our Template and these classes. Pages in pages/ replace
// Keycloakify's page for the same pageId: one instruction, one action,
// extras behind a tap. Keycloak's default CSS is off.
export default function KcPage({ kcContext }: { kcContext: KcContext }) {
  const { i18n } = useI18n({ kcContext })
  const common = {
    i18n,
    classes,
    Template,
    doUseDefaultCss: false,
  }
  // Keycloak sends many unrelated notices through info.ftl. Only replace
  // the English membership confirmation, with its original action intact.
  if (
    kcContext.pageId === 'info.ftl' &&
    kcContext.messageHeader &&
    kcContext.actionUri &&
    !kcContext.skipLink &&
    !kcContext.pageRedirectUri &&
    !kcContext.requiredActions?.length &&
    kcContext.message.type !== 'error'
  ) {
    const header = i18n.advancedMsgStr(kcContext.messageHeader)
    const stored = /^You are about to join organization (.+)$/.exec(header)?.[1]
    if (
      stored &&
      kcContext.message.summary ===
        i18n.msgStr('organization.confirm-membership', stored)
    ) {
      // The directory appends one unique account ID. Preserve any
      // parentheses in the original name and render it as text.
      const name = stored.replace(/ \(c[0-9a-hjkmnp-tv-z]{5}\)$/, '')
      return (
        <Template
          {...common}
          kcContext={kcContext}
          displayMessage={false}
          headerNode={<span className='wrap-anywhere'>Join {name}</span>}
        >
          <p className={lead}>
            Accept this invitation to join the organisation. Then return to
            Arc Forge to continue.
          </p>
          <a href={kcContext.actionUri} className={primaryButton}>
            Accept invitation
          </a>
        </Template>
      )
    }
  }
  return (
    <Suspense>
      {(() => {
        switch (kcContext.pageId) {
          case 'login.ftl':
            return <Login kcContext={kcContext} {...common} />
          case 'login-config-totp.ftl':
            return <LoginConfigTotp kcContext={kcContext} {...common} />
          case 'login-otp.ftl':
            return <LoginOtp kcContext={kcContext} {...common} />
          case 'login-recovery-authn-code-config.ftl':
            return (
              <LoginRecoveryAuthnCodeConfig kcContext={kcContext} {...common} />
            )
          case 'login-recovery-authn-code-input.ftl':
            return (
              <LoginRecoveryAuthnCodeInput kcContext={kcContext} {...common} />
            )
          case 'login-reset-password.ftl':
            return <LoginResetPassword kcContext={kcContext} {...common} />
          case 'login-verify-email.ftl':
            return <LoginVerifyEmail kcContext={kcContext} {...common} />
          case 'register.ftl':
            return (
              <Register
                kcContext={kcContext}
                {...common}
                UserProfileFormFields={UserProfileFormFields}
              />
            )
          case 'select-authenticator.ftl':
            return <SelectAuthenticator kcContext={kcContext} {...common} />
          case 'select-organization.ftl':
            return <SelectOrganization kcContext={kcContext} {...common} />
          case 'webauthn-authenticate.ftl':
            return <WebauthnAuthenticate kcContext={kcContext} {...common} />
          case 'webauthn-register.ftl':
            return <WebauthnRegister kcContext={kcContext} {...common} />
          case 'error.ftl': {
            const restartFailed =
              location.pathname.endsWith('/login-actions/restart') &&
              kcContext.message.type === 'error' &&
              kcContext.message.summary === i18n.msgStr('cookieNotFoundMessage')
            if (restartFailed) {
              // Access uses one Keycloak client for many apps. Do not infer
              // the app from stale client data or a return URL in the request.
              const isPlatform = kcContext.client?.clientId === 'console-signin'
              return (
                <PageFrame
                  {...common}
                  kcContext={{ ...kcContext, auth: undefined }}
                  displayMessage={false}
                  headerNode={i18n.msg('cookieNotFoundMessage')}
                >
                  <p className={lead}>
                    {i18n.msg(
                      isPlatform ? 'restartPlatformHelp' : 'restartOriginalAppHelp'
                    )}
                  </p>
                  <a className={primaryButton} href='https://platform.arcforge.au/'>
                    {i18n.msg(isPlatform ? 'signInAgain' : 'openPlatform')}
                  </a>
                </PageFrame>
              )
            }
          }
          // Other errors fall through to Keycloak's default page.
          default:
            return (
              <DefaultPage
                kcContext={kcContext}
                {...common}
                UserProfileFormFields={UserProfileFormFields}
                doMakeUserConfirmPassword
              />
            )
        }
      })()}
    </Suspense>
  )
}

const input =
  'h-10 w-full rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none transition-[color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm'
const button =
  'inline-flex h-10 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 cursor-pointer'

const classes = {
  kcFormGroupClass: 'mb-4 flex flex-col gap-2',
  kcLabelWrapperClass: '',
  kcLabelClass: 'text-sm font-medium',
  kcInputWrapperClass: 'flex flex-col gap-1.5',
  kcInputClass: input,
  kcInputGroup: 'relative flex items-center',
  kcInputErrorMessageClass: 'text-sm text-destructive',
  kcInputHelperTextBeforeClass: 'text-xs text-muted-foreground',
  kcInputHelperTextAfterClass: 'text-xs text-muted-foreground',
  kcFormPasswordVisibilityButtonClass:
    'absolute end-1 flex size-8 items-center justify-center rounded text-muted-foreground hover:text-foreground cursor-pointer',
  kcFormPasswordVisibilityIconShow: 'af-icon af-eye',
  kcFormPasswordVisibilityIconHide: 'af-icon af-eye-off',
  kcFormSettingClass:
    'mb-4 flex flex-wrap items-center justify-between gap-2 text-sm',
  kcFormOptionsClass: '',
  kcFormOptionsWrapperClass: 'text-sm',
  kcFormButtonsClass: 'mt-2 flex flex-col gap-2',
  kcFormButtonsWrapperClass: 'flex flex-col gap-2',
  kcCheckboxInputClass: 'size-4 accent-primary',
  kcButtonClass: button,
  kcButtonPrimaryClass:
    'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
  kcButtonSecondaryClass:
    'border bg-background text-foreground shadow-xs hover:bg-accent',
  kcButtonDefaultClass:
    'border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground',
  kcButtonBlockClass: 'w-full',
  kcButtonLargeClass: '',
  kcAlertClass: '',
  kcSignUpClass: 'mt-6 text-center text-sm text-muted-foreground',
  kcInfoAreaWrapperClass: '',
  kcFormSocialAccountSectionClass: 'mt-6',
  kcFormSocialAccountListClass: 'flex flex-col gap-2',
  kcFormSocialAccountListGridClass: 'grid grid-cols-2 gap-2',
  kcFormSocialAccountListButtonClass: `${button} w-full border bg-background hover:bg-accent`,
  kcFormSocialAccountGridItem: '',
  kcFormSocialAccountNameClass: '',
  kcCommonLogoIdP: 'hidden',
  kcSelectAuthListClass: 'flex flex-col gap-2',
  kcSelectAuthListItemClass:
    'flex w-full items-center gap-3 rounded-lg border p-3 text-start hover:bg-accent cursor-pointer',
  kcSelectAuthListItemTitle: 'text-sm font-medium',
  kcSelectAuthListItemDescriptionClass: 'text-xs text-muted-foreground',
  kcSelectAuthListItemFillClass: 'hidden',
  kcSelectAuthListItemArrowClass: 'hidden',
  kcSelectAuthListItemArrowIconClass: 'hidden',
  kcSelectAuthListItemIconClass: 'hidden',
  kcSelectAuthListItemIconPropertyClass: 'hidden',
  kcSelectAuthListItemBodyClass: 'flex-1',
  kcWebAuthnKeyIcon: 'hidden',
  kcWebAuthnDefaultIcon: 'hidden',
  kcFormClass: '',
  kcFormHeaderClass: '',
  kcContentWrapperClass: '',
  kcTextareaClass: `${input} h-auto min-h-24 py-2`,
} satisfies { [key in ClassKey]?: string }
