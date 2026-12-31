export function decodeProof(value: string, size: number) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('invalid encoding')
  const bytes = Uint8Array.from(
    atob(value.replaceAll('-', '+').replaceAll('_', '/')),
    (char) => char.charCodeAt(0)
  )
  if (
    bytes.length !== size ||
    btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '') !== value
  )
    throw new Error('invalid encoding')
  return bytes
}

export async function verifyLocalProof(
  key: string,
  signature: string,
  fields: readonly (string | number)[]
) {
  try {
    const publicKey = await crypto.subtle.importKey(
      'raw',
      decodeProof(key, 32),
      'Ed25519',
      false,
      ['verify']
    )
    return await crypto.subtle.verify(
      'Ed25519',
      publicKey,
      decodeProof(signature, 64),
      new TextEncoder().encode(JSON.stringify(fields))
    )
  } catch {
    return false
  }
}
