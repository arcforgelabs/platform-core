import { i18nBuilder } from 'keycloakify/login'
import type { ThemeName } from '../kc.gen'

// Our wording overrides Keycloak's default English messages.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- ofTypeI18n is only read as a type
const { useI18n, ofTypeI18n } = i18nBuilder
  .withThemeName<ThemeName>()
  .withCustomTranslations({
    en: {
      loginAccountTitle: 'Sign in',
      loginTitle: 'Arc Forge sign-in',
      loginTitleHtml: 'Arc Forge',
      doLogIn: 'Sign in',
      'identity-provider-login-label': 'Or sign in with',
      // Google, Microsoft or GitHub with no account: while self sign-up is
      // off, a provider only joins an account that exists.
      cookieNotFoundMessage: 'We couldn’t resume this sign-in',
      restartPlatformHelp: 'Start a new sign-in from Platform.',
      restartOriginalAppHelp:
        'Open the app you were trying to use and sign in again. If you meant to open Platform, use the button below.',
      signInAgain: 'Sign in again',
      openPlatform: 'Open Platform',
      errorTitle: 'We could not sign you in',
      federatedIdentityUnavailableMessage:
        'There is no Arc Forge account for {0}. Sign in with your email and password instead.',
      loginTotpTitle: 'Set up two-step verification',
      'webauthn-passwordless-login-title': 'Sign in with a passkey',
      'webauthn-registration-title': 'Add a passkey',
      doForgotPassword: 'Forgot password?',
      doTryAnotherWay: 'Try another way',
      // Self sign-up: the link under the sign-in form, and the first
      // password of a new person (staff or sign-up).
      noAccount: "Don't have an account?",
      doRegister: 'Sign up',
      updatePasswordMessage: 'Choose a password for your sign-in.',
      configureTotpMessage:
        'Your account needs two-step sign-in. It takes about a minute.',
    },
  })
  .build()

type I18n = typeof ofTypeI18n

export { useI18n, type I18n }
