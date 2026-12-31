import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import { describe, expect, it } from 'vitest'
import { AccessError, verifyAccess } from './access'

const teamDomain = 'https://team.cloudflareaccess.com'
const audience = 'console-aud'

async function setup() {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }
  const keys = createLocalJWKSet({ keys: [jwk] })
  const sign = (
    claims: Record<string, unknown>,
    opts: { iss?: string; aud?: string; exp?: string } = {}
  ) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? teamDomain)
      .setAudience(opts.aud ?? audience)
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? '5m')
      .sign(privateKey)
  return { keys, sign }
}

const req = (token?: string) =>
  new Request('https://console.example/api/me', {
    headers: token ? { 'cf-access-jwt-assertion': token } : {},
  })

describe('verifyAccess', () => {
  it('accepts a valid token and returns the email in lower case', async () => {
    const { keys, sign } = await setup()
    const id = await verifyAccess(
      req(await sign({ email: 'Jordan@Acme.example' })),
      { teamDomain, audience, keys }
    )
    expect(id).toEqual({
      email: 'jordan@acme.example',
      name: 'jordan',
      uid: '',
      orgs: [],
      amr: [],
      issuedAt: expect.any(Number),
    })
  })

  it('refuses a request with no token', async () => {
    const { keys } = await setup()
    await expect(
      verifyAccess(req(), { teamDomain, audience, keys })
    ).rejects.toBeInstanceOf(AccessError)
  })

  it('refuses a token for another Access app', async () => {
    const { keys, sign } = await setup()
    const token = await sign({ email: 'a@b.example' }, { aud: 'other-app' })
    await expect(
      verifyAccess(req(token), { teamDomain, audience, keys })
    ).rejects.toBeInstanceOf(AccessError)
  })

  it('refuses a token from another team', async () => {
    const { keys, sign } = await setup()
    const token = await sign(
      { email: 'a@b.example' },
      { iss: 'https://evil.cloudflareaccess.com' }
    )
    await expect(
      verifyAccess(req(token), { teamDomain, audience, keys })
    ).rejects.toBeInstanceOf(AccessError)
  })

  it('refuses an expired token', async () => {
    const { keys, sign } = await setup()
    const token = await sign({ email: 'a@b.example' }, { exp: '-1m' })
    await expect(
      verifyAccess(req(token), { teamDomain, audience, keys })
    ).rejects.toBeInstanceOf(AccessError)
  })

  it('refuses a token signed by another key', async () => {
    const { keys } = await setup()
    const other = await setup()
    const token = await other.sign({ email: 'a@b.example' })
    await expect(
      verifyAccess(req(token), { teamDomain, audience, keys })
    ).rejects.toBeInstanceOf(AccessError)
  })

  it('refuses a token with no email', async () => {
    const { keys, sign } = await setup()
    await expect(
      verifyAccess(req(await sign({})), { teamDomain, audience, keys })
    ).rejects.toBeInstanceOf(AccessError)
  })

  it('refuses when the deploy did not set the audience', async () => {
    const { keys, sign } = await setup()
    const token = await sign({ email: 'a@b.example' })
    await expect(
      verifyAccess(req(token), { teamDomain, audience: '', keys })
    ).rejects.toBeInstanceOf(AccessError)
  })

  it('reads uid and the flat organization claim that Access passes', async () => {
    const { keys, sign } = await setup()
    const uid = '154503e8-c46d-48e2-80f3-a6e05ee4278b'
    const id = await verifyAccess(
      req(
        await sign({
          email: 'a@b.example',
          custom: { uid, organization: ['c7k2mq', 'c0test', 'Not An ID'] },
        })
      ),
      { teamDomain, audience, keys }
    )
    expect(id.uid).toBe(uid)
    expect(id.orgs).toEqual(['c0test', 'c7k2mq'])
  })

  it('drops a uid that is not a Keycloak user ID', async () => {
    const { keys, sign } = await setup()
    const id = await verifyAccess(
      req(await sign({ email: 'a@b.example', uid: '../admin' })),
      { teamDomain, audience, keys }
    )
    expect(id.uid).toBe('')
  })

  it('reads the sign-in methods and drops unknown ones', async () => {
    const { keys, sign } = await setup()
    const id = await verifyAccess(
      req(
        await sign({
          email: 'a@b.example',
          custom: { amr: ['pwd', 'hwk', 'mfa', 7] },
        })
      ),
      { teamDomain, audience, keys }
    )
    expect(id.amr).toEqual(['pwd', 'hwk'])
  })

  it('reads the Keycloak sign-in time, and only a whole number', async () => {
    const { keys, sign } = await setup()
    const read = async (custom: Record<string, unknown>) =>
      (
        await verifyAccess(req(await sign({ email: 'a@b.example', custom })), {
          teamDomain,
          audience,
          keys,
        })
      ).authTime
    expect(await read({ keycloak_auth_time: 1795000000 })).toBe(1795000000)
    expect(await read({ keycloak_auth_time: '1795000000' })).toBe(1795000000)
    for (const invalid of ['soon', true, 0, 1.5, '17.5', '']) {
      expect(await read({ keycloak_auth_time: invalid })).toBeUndefined()
    }
    // The signed token has a fresh iat. It cannot replace the login time.
    expect(await read({})).toBeUndefined()
    expect(await read({ auth_time: 1795000000 })).toBeUndefined()
  })
})
