import { useState } from 'react'
import type { JSX } from 'keycloakify/tools/JSX'
import type { LazyOrNot } from 'keycloakify/tools/LazyOrNot'
import { getKcClsx } from 'keycloakify/login/lib/kcClsx'
import type { UserProfileFormFieldsProps } from 'keycloakify/login/UserProfileFormFieldsProps'
import type { PageProps } from 'keycloakify/login/pages/PageProps'
import type { KcContext } from '../KcContext'
import type { I18n } from '../i18n'
import { lead, primaryButton } from '../ui'

type Props = PageProps<Extract<KcContext, { pageId: 'register.ftl' }>, I18n> & {
  UserProfileFormFields: LazyOrNot<
    (props: UserProfileFormFieldsProps) => JSX.Element
  >
}

// Self sign-up (tofu/keycloak self_registration_enabled). One form, one
// button. Only the required user-profile fields show: the email (
// 17 Nov 2026). Optional ones, such as the name, wait for the console
// account page. With the email check on, Keycloak asks for the
// password after this page, then sends the link. No reCAPTCHA: the edge
// challenge (tofu/edge-rules) guards this page.
export default function Register(props: Props) {
  const {
    kcContext,
    i18n,
    doUseDefaultCss,
    Template,
    classes,
    UserProfileFormFields,
  } = props
  const { kcClsx } = getKcClsx({ doUseDefaultCss, classes })
  const { url, messagesPerField } = kcContext
  const [submittable, setSubmittable] = useState(false)
  // Built once: the form keeps its typed values only while this object
  // stays the same.
  const [signUpContext] = useState(() => ({
    ...kcContext,
    profile: {
      ...kcContext.profile,
      attributesByName: Object.fromEntries(
        Object.entries(kcContext.profile.attributesByName).filter(
          ([name, a]) => a.required || name === 'email'
        )
      ),
    },
  }))

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      doUseDefaultCss={doUseDefaultCss}
      classes={classes}
      headerNode='Create your account'
      displayMessage={messagesPerField.exists('global')}
    >
      <p className={lead}>
        Enter your email. You choose a password next.
      </p>
      <form
        id='kc-register-form'
        action={url.registrationAction}
        method='post'
        className='flex flex-col'
      >
        <UserProfileFormFields
          kcContext={signUpContext}
          i18n={i18n}
          kcClsx={kcClsx}
          onIsFormSubmittableValueChange={setSubmittable}
          doMakeUserConfirmPassword
        />
        <button
          type='submit'
          disabled={!submittable}
          className={`${primaryButton} mt-2`}
        >
          Continue
        </button>
      </form>
      <p className='mt-6 text-center text-sm text-muted-foreground'>
        Already have an account?{' '}
        <a
          href={url.loginUrl}
          className='text-foreground underline-offset-4 hover:underline'
        >
          Sign in
        </a>
      </p>
    </Template>
  )
}
