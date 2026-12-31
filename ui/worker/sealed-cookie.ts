// Sealed cookies: AES-GCM with a key derived (HKDF) from the Worker's
// Keycloak secret, so there is no new key to place. HttpOnly, Secure,
// SameSite=Lax, host-only (__Host- names). Each value has its own end time.
const enc = new TextEncoder()
const dec = new TextDecoder()

export function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(b, (c) => c.charCodeAt(0))
}

// purpose: one key for each kind of cookie, so a value sealed for one kind
// does not open as another.
export async function cookieKey(
  source: string,
  purpose = 'me-account-cookie-v1'
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    'raw',
    enc.encode(source),
    'HKDF',
    false,
    ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode('arcforge-console'),
      info: enc.encode(purpose),
    },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

export async function seal(key: CryptoKey, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      enc.encode(JSON.stringify(value))
    )
  )
  const out = new Uint8Array(iv.length + ct.length)
  out.set(iv)
  out.set(ct, iv.length)
  return b64url(out)
}

export async function open<T extends { exp: number }>(
  key: CryptoKey,
  sealed: string | undefined,
  now: number
): Promise<T | null> {
  if (!sealed) return null
  try {
    const raw = fromB64url(sealed)
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: raw.slice(0, 12) },
      key,
      raw.slice(12)
    )
    const v = JSON.parse(dec.decode(pt)) as T
    return typeof v.exp === 'number' && v.exp > now ? v : null
  } catch {
    return null
  }
}

export function cookieOf(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return v.join('=')
  }
  return undefined
}

export function setCookie(
  name: string,
  value: string,
  seconds: number
): string {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`
}
