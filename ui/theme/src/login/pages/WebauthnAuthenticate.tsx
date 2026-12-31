import { useScript } from 'keycloakify/login/pages/WebauthnAuthenticate.useScript'
import type { PageProps } from 'keycloakify/login/pages/PageProps'
import type { KcContext } from '../KcContext'
import type { I18n } from '../i18n'
import { lead, primaryButton } from '../ui'

type Props = PageProps<
  Extract<KcContext, { pageId: 'webauthn-authenticate.ftl' }>,
  I18n
>

const authButtonId = 'authenticateWebAuthnButton'

// The security key step: one line and one button. The browser asks for
// the key. Keycloakify's default page drew no title and an empty button
// with this theme (found by the sign-in rule test, 13 Nov 2026).
export default function WebauthnAuthenticate(props: Props) {
  const { kcContext, i18n, doUseDefaultCss, Template, classes } = props
  const { url } = kcContext
  useScript({ authButtonId, kcContext, i18n })

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      doUseDefaultCss={doUseDefaultCss}
      classes={classes}
      headerNode='Use your security key'
    >
      <p className={lead}>
        Put in or touch your security key when your browser asks.
      </p>
      <form id='webauth' action={url.loginAction} method='post'>
        <input type='hidden' id='clientDataJSON' name='clientDataJSON' />
        <input type='hidden' id='authenticatorData' name='authenticatorData' />
        <input type='hidden' id='signature' name='signature' />
        <input type='hidden' id='credentialId' name='credentialId' />
        <input type='hidden' id='userHandle' name='userHandle' />
        <input type='hidden' id='error' name='error' />
      </form>
      {kcContext.authenticators && (
        <form id='authn_select'>
          {kcContext.authenticators.authenticators.map((a) => (
            <input
              key={a.credentialId}
              type='hidden'
              name='authn_use_chk'
              value={a.credentialId}
            />
          ))}
        </form>
      )}
      <button
        type='button'
        id={authButtonId}
        className={primaryButton}
        autoFocus
      >
        Use security key
      </button>
    </Template>
  )
}
