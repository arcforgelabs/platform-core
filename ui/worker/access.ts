// Checks the Cloudflare Access token on each request. Access sits in front of
// the console, but the Worker still checks the signature and audience itself:
// a request that reached the Worker some other way must not be trusted.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

export type Identity = {
  email: string
  name: string
  // The Keycloak user ID (claim uid) and the account IDs the person is in
  // (claim organization). Hints for finding the person only: roles are read
  // live from Keycloak (authz.ts). Empty for a sign-in without them.
  uid: string
  orgs: string[]
  // How the person signed in (claim amr, tofu/keycloak signin-rules.tf):
  // pwd, otp (code app), hwk (security key or passkey). Empty when the
  // sign-in did not say.
  amr?: string[]
  // When Keycloak last asked the person to sign in, in seconds (claim
  // keycloak_auth_time, passed by the step-up login method only). The step-up must
  // be this fresh: Access alone could re-issue its token without Keycloak.
  authTime?: number
  // When Access issued this token (claim iat), in seconds: a new Access
  // sign-in starts the console's idle clock again (session.ts).
  issuedAt?: number
  // This request came through the step-up Access app (path
  // /api/staff/high, a fresh sign-in) and the sign-in used a security key.
  // Set by index.ts, never from a claim. Staff big actions need it
  // (staff.ts).
  stepUp?: boolean
  // This request came through the customer flow on /api/high, and
  // Keycloak asked the person to sign in less than 10
  // minutes ago, with any factor (routes/removals.ts). Set by index.ts,
  // never from a claim. An Owner's box delete needs it.
  fresh?: boolean
}

const AMR = ['pwd', 'otp', 'hwk']

// An account ID: the Organization alias and the customer file name.
export const ACCOUNT_ID = /^c[0-9a-hjkmnp-tv-z]{5}$/
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// Access puts the OIDC claims of its login method under "custom"; accept
// them at the top level as well.
function claim(payload: Record<string, unknown>, name: string): unknown {
  const custom = payload.custom
  if (custom && typeof custom === 'object' && name in custom)
    return (custom as Record<string, unknown>)[name]
  return payload[name]
}

export class AccessError extends Error {}

const keySets = new Map<string, JWTVerifyGetKey>()

function teamKeys(teamDomain: string): JWTVerifyGetKey {
  let keys = keySets.get(teamDomain)
  if (!keys) {
    keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', teamDomain))
    keySets.set(teamDomain, keys)
  }
  return keys
}

export async function verifyAccess(
  request: Request,
  options: { teamDomain: string; audience: string; keys?: JWTVerifyGetKey }
): Promise<Identity> {
  const token = request.headers.get('cf-access-jwt-assertion')
  if (!token) throw new AccessError('no Access token')
  if (!options.teamDomain || !options.audience) {
    throw new AccessError('ACCESS_TEAM_DOMAIN or ACCESS_AUD is not set')
  }

  let payload
  try {
    ;({ payload } = await jwtVerify(
      token,
      options.keys ?? teamKeys(options.teamDomain),
      {
        issuer: options.teamDomain,
        audience: options.audience,
        algorithms: ['RS256'],
      }
    ))
  } catch (_e) {
    throw new AccessError('Access token is not valid')
  }

  const email =
    typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
  if (!email) throw new AccessError('Access token has no email')
  const uid = claim(payload, 'uid')
  const orgs = claim(payload, 'organization')
  const amr = claim(payload, 'amr')
  // Only Keycloak's sign-in time can establish hardware-key freshness.
  // Keycloak sends it as a string of digits (Access drops it as a number).
  const rawAuthTime = claim(payload, 'keycloak_auth_time')
  const authTime =
    typeof rawAuthTime === 'string' && /^[0-9]{1,15}$/.test(rawAuthTime)
      ? Number(rawAuthTime)
      : rawAuthTime
  return {
    email,
    name: email.split('@')[0],
    uid: typeof uid === 'string' && UID.test(uid) ? uid : '',
    orgs: (Array.isArray(orgs) ? orgs : typeof orgs === 'string' ? [orgs] : [])
      .filter((o): o is string => typeof o === 'string' && ACCOUNT_ID.test(o))
      .sort(),
    amr: (Array.isArray(amr) ? amr : []).filter(
      (m): m is string => typeof m === 'string' && AMR.includes(m)
    ),
    ...(typeof authTime === 'number' &&
    Number.isSafeInteger(authTime) &&
    authTime > 0
      ? { authTime }
      : {}),
    ...(typeof payload.iat === 'number' && Number.isSafeInteger(payload.iat)
      ? { issuedAt: payload.iat }
      : {}),
  }
}

// The order runner's machine token (platform#1078): an Access service token
// on its own Access app, so its audience is not the person app's. The token
// has no email; common_name is the service token's client ID, and only the
// one named token is let in.
export async function verifyService(
  request: Request,
  options: {
    teamDomain: string
    audience: string
    clientId: string
    keys?: JWTVerifyGetKey
  }
): Promise<void> {
  if (!options.clientId)
    throw new AccessError('the runner API is not configured')
  const clientId = await serviceClientId(request, options)
  if (clientId !== options.clientId)
    throw new AccessError('not the runner service token')
}

// The client ID of the Access service token that signed this request, after
// the token is checked. A person's sign-in on a service app has an email;
// a service token has none (or an empty one), so a person is refused.
export async function serviceClientId(
  request: Request,
  options: { teamDomain: string; audience: string; keys?: JWTVerifyGetKey }
): Promise<string> {
  const token = request.headers.get('cf-access-jwt-assertion')
  if (!token) throw new AccessError('no Access token')
  if (!options.teamDomain || !options.audience)
    throw new AccessError('the service API is not configured')
  let payload
  try {
    ;({ payload } = await jwtVerify(
      token,
      options.keys ?? teamKeys(options.teamDomain),
      {
        issuer: options.teamDomain,
        audience: options.audience,
        algorithms: ['RS256'],
      }
    ))
  } catch (_e) {
    throw new AccessError('Access token is not valid')
  }
  const email = typeof payload.email === 'string' ? payload.email.trim() : ''
  if (typeof payload.common_name !== 'string' || !payload.common_name || email)
    throw new AccessError('not a service token')
  return payload.common_name
}
