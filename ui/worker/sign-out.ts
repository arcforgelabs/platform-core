// Sign out (24 Nov 2026): end every sign-in in this browser, and stay
// on Arc Forge pages from start to end. A person has two sign-ins here:
//
//   1. Keycloak (accounts.arcforge.au): the Arc Forge sign-in itself.
//   2. Cloudflare Access: the team session, and the console's own cookie.
//
// With the console's own sign-in (signin.ts, platform#1927) its cookie
// __Host-af-signin is a third; it ends at SIGNED_OUT, the last step, so the
// trip itself still has a person.
//
// Access logout alone left the Keycloak session alive, so the next sign-in
// went through Keycloak silently as the same person, or as whoever last
// signed in on that browser. And it ended on Cloudflare's own page.
//
// Order: Keycloak first, then Access (its app logout also ends the team
// session), then the console address. With no session left, that address
// opens the Arc Forge sign-in page. The Keycloak step is a silent trip
// (routes/me-account.ts, /api/me/account/end) that ends the session from
// the Worker, so no "sign out?" page shows. Without the Worker's Keycloak
// secret, Keycloak's own logout page asks instead. Either way the browser
// comes back to SIGNED_OUT while Access still lets it in.

const SIGN_OUT = '/auth/sign-out'
const SIGNED_OUT = '/auth/signed-out'
// The public client that may come back to SIGNED_OUT (tofu/keycloak
// me-account.tf).
const CLIENT_ID = 'console-account'
// The console's own cookies: the person's Keycloak token, its trip, the
// idle clock (session.ts) and the console sign-in (signin.ts).
const SIGNIN = '__Host-af-signin'
const COOKIES = [
  '__Host-af-account',
  '__Host-af-account-flow',
  '__Host-af-archive',
  '__Host-af-session',
  '__Host-af-signin-flow',
  '__Host-af-signin-tried',
  SIGNIN,
]
const END_TRIP = '/api/me/account/end'

interface SignOutEnv {
  KEYCLOAK_ISSUER?: string
  KEYCLOAK_CLIENT_SECRET?: string
  CONSOLE_ORIGIN?: string
}

// Access app logout, then the console address. On 25 Nov 2026 the app
// logout ended the Access team session too: the next visit went to the
// Keycloak sign-in (Keycloak log, cloudflare-access LOGIN 02:35:22 UTC),
// and the team-domain logout after it showed Cloudflare's "Failed to log
// out." page. So there is no team-domain step. Access accepts
// returnTo only for an address in the same Access account.
function accessLogout(origin: string): string {
  return `/cdn-cgi/access/logout?returnTo=${encodeURIComponent(`${origin}/`)}`
}

function to(location: string, clear: boolean, keep: string[] = []): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' })
  if (clear)
    for (const name of COOKIES.filter((c) => !keep.includes(c)))
      headers.append(
        'set-cookie',
        `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`
      )
  return new Response(null, { status: 302, headers })
}

export function handleSignOut(
  request: Request,
  env: SignOutEnv
): Response | null {
  const url = new URL(request.url)
  if (url.pathname !== SIGN_OUT && url.pathname !== SIGNED_OUT) return null
  if (request.method !== 'GET')
    return new Response(null, { status: 405, headers: { allow: 'GET' } })
  const origin = env.CONSOLE_ORIGIN || url.origin
  const access = accessLogout(origin)
  if (url.pathname === SIGNED_OUT || !env.KEYCLOAK_ISSUER)
    return to(access, true)
  // The trip still needs the console sign-in to know the person: it is
  // cleared at SIGNED_OUT, the last step.
  if (env.KEYCLOAK_CLIENT_SECRET) return to(END_TRIP, true, [SIGNIN])
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    post_logout_redirect_uri: `${origin}${SIGNED_OUT}`,
  })
  const issuer = env.KEYCLOAK_ISSUER.replace(/\/+$/, '')
  return to(`${issuer}/protocol/openid-connect/logout?${q}`, true)
}
