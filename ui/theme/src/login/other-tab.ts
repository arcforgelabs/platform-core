import type { KcContext } from './KcContext'

// Keycloak watches every sign-in page: when the person finishes signing in
// in another tab (for example, the email check link opens a new tab), the
// old tab goes to `ssoLoginInOtherTabsUrl`, a "restart" link for the same
// client. Account invites run under Keycloak's built-in `account` client,
// with the console as the return address. That client accepts only its own
// account page as a return address, so the old tab showed "Invalid
// parameter: redirect_uri".
//
// For the `account` client only, the old tab goes straight to the return
// address instead, when it is an Arc Forge https address (or localhost for
// the local test). The person already has a session there, so the console
// opens. Any other address keeps Keycloak's own link, so this never sends a
// person to a site that is not ours.
export function otherTabUrl(kcContext: KcContext): string {
  const own = kcContext.url.ssoLoginInOtherTabsUrl
  if (kcContext.client?.clientId !== 'account') return own
  try {
    const data = new URL(own, window.location.href).searchParams.get(
      'client_data'
    )
    if (!data) return own
    const json = atob(data.replace(/-/g, '+').replace(/_/g, '/'))
    const ru: unknown = JSON.parse(json).ru
    if (typeof ru !== 'string') return own
    const to = new URL(ru)
    const ours =
      to.protocol === 'https:' &&
      (to.hostname === 'arcforge.au' || to.hostname.endsWith('.arcforge.au'))
    const local = to.protocol === 'http:' && to.hostname === 'localhost'
    if (!ours && !local) return own
    return to.origin + to.pathname
  } catch {
    return own
  }
}
