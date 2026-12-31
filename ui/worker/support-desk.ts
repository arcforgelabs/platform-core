// The support desk (Citadel step 6): Chatwoot on chatwoot-1
// (tofu/chatwoot-host).
//
// Customers: the console page loads Chatwoot's chat widget, and tells it
// who the person is. Chatwoot takes that only with a hash of the person's
// ID, made here with the website inbox's identity key, so a ticket's contact
// is always a real console person ("Enforce user identity validation" is on
// in the inbox). Chatwoot keeps the ID as the contact's identifier. The page
// sends only a name besides (the widget needs one), never the email: Chatwoot
// merges contacts by email, and an outsider can put any email on their own
// anonymous contact. The staff page trusts a ticket only when Chatwoot marks
// its contact inbox verified (src/lib/support-desk.ts).
//
// Staff: Chatwoot shows the console page /desk-panel beside each
// ticket (a Chatwoot dashboard app). The page reads the contact's
// identifier, only on a ticket whose contact inbox passed the hash
// (hmac_verified), and shows that person's accounts from the staff account
// search.
// Only this page may be framed, and only by the support desk.
//
// Bindings (tofu/console support-desk.tf). The address alone turns on the
// desk page and the page policy; the widget needs all three:
//   CHATWOOT_URL            plain, the desk's origin, https://support.arcforge.au
//   CHATWOOT_WEBSITE_TOKEN  plain, the website inbox's token (public: the
//                           page shows it)
//   CHATWOOT_IDENTITY_KEY   secret, the inbox's identity validation key

export interface SupportDeskEnv {
  CHATWOOT_URL?: string
  CHATWOOT_WEBSITE_TOKEN?: string
  CHATWOOT_IDENTITY_KEY?: string
}

export const SUPPORT_DESK_PAGE = '/desk-panel'

// The desk's origin, or null when it is not set or is not an https origin.
export function deskOrigin(env: SupportDeskEnv): string | null {
  // A host name only: no port, path, wildcard or other CSP word.
  const value = env.CHATWOOT_URL ?? ''
  return /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value) ? value : null
}

export function configuredDeskOrigin(
  env: SupportDeskEnv & { CHATWOOT_BRIDGE_URL?: string }
): string | null {
  return (
    deskOrigin({ CHATWOOT_URL: env.CHATWOOT_BRIDGE_URL }) ?? deskOrigin(env)
  )
}

// Cloud Chatwoot cannot use the console's SameSite=Lax session in its frame.
// Show only a link here. Staff sign in and use the tools in their own tab.
export function deskSignInLink(head: boolean): Response {
  return new Response(
    head
      ? null
      : `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Arc Forge staff ticket tools</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 1rem; font: 1rem/1.5 system-ui, sans-serif; }
</style>
<main>
  <p>To generate a support code, copy this conversation's link and paste it in Staff → Tickets.</p>
  <a href="/staff/tickets" target="_blank" rel="noopener noreferrer">Open staff ticket tools in a new tab</a>
</main>
</html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } }
  )
}

export type SupportChat = {
  url: string
  websiteToken: string
  identifier: string
  identifierHash: string
}

// What the page gives the widget, or null when the desk is off.
export async function supportChat(
  env: SupportDeskEnv,
  uid: string
): Promise<SupportChat | null> {
  const url = deskOrigin(env)
  const token = env.CHATWOOT_WEBSITE_TOKEN ?? ''
  const key = env.CHATWOOT_IDENTITY_KEY ?? ''
  if (!url || !/^[A-Za-z0-9]{8,64}$/.test(token) || !key || !uid) return null
  return {
    url,
    websiteToken: token,
    identifier: uid,
    identifierHash: await hmac(key, uid),
  }
}

// HMAC-SHA256, in hex: what Chatwoot checks as identifier_hash.
export async function hmac(key: string, text: string): Promise<string> {
  const enc = new TextEncoder()
  const k = await crypto.subtle.importKey(
    'raw',
    enc.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(text))
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

// The page's policy with the desk's widget allowed: its loader script (only
// that file: the desk also serves other scripts) and its frame. The page
// itself sends the widget nothing over the network.
export function withDesk(csp: string, origin: string | null): string {
  if (!origin) return csp
  return csp
    .replace("script-src 'self'", `script-src 'self' ${origin}/packs/js/sdk.js`)
    .replace('frame-src ', `frame-src ${origin} `)
}

// The staff page beside a ticket: only the desk may frame it.
export function framedByDesk(csp: string, origin: string): string {
  return csp.replace("frame-ancestors 'none'", `frame-ancestors ${origin}`)
}
