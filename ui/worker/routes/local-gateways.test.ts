import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory } from '../keycloak'

it('binds one signed response to the issuing owner and account, and makes revocation durable', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'pair',
          modules: true,
          script: 'export default {fetch() {return new Response()}}',
          d1Databases: { DB: 'pair' },
        },
      ],
    })
  )
  try {
    const db = (await mf.getD1Database('DB', 'pair')) as unknown as D1Database
    const statements = readFileSync(
      'worker/migrations/0015_local_gateways.sql',
      'utf8'
    )
      .replace(/^--.*$/gm, '')
      .split(';')
      .filter((sql) => sql.trim())
    await db.batch(statements.map((sql) => db.prepare(sql)))
    const origin = 'https://console.example'
    const env = { CONSOLE_ORIGIN: origin, CHECKOUT_DB: db } as Env
    let afterAuthorization: (() => void) | undefined
    const directory = {
      roleOf: async (_account: string, person: string) => {
        afterAuthorization?.()
        return person === 'member' ? 'member' : 'owner'
      },
    } as unknown as AccountsDirectory
    const call = (
      method: string,
      path = '',
      body?: unknown,
      uid = 'owner',
      account = 'cabcde'
    ) =>
      handleApi(
        new Request(
          origin + '/api/accounts/' + account + '/local-gateways' + path,
          {
            method,
            headers: { origin, 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
          }
        ),
        env,
        {
          directory,
          verify: async () => ({
            email: 'test@example.com',
            uid,
            name: uid,
            orgs: [],
          }),
        }
      )
    expect((await call('POST', '', {}, 'member')).status).toBe(403)
    const response = await call('POST', '', {})
    expect(response.status).toBe(201)
    const { pairing } = (await response.json()) as { pairing: string }
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const name = 'Test Gateway'
    const proof = {
      version: 1,
      name,
      key: publicKey.export({ format: 'jwk' }).x,
      signature: sign(
        null,
        Buffer.from(
          JSON.stringify(['arcforge-local-v1', 'cabcde', pairing, name])
        ),
        privateKey
      ).toString('base64url'),
    }
    expect(
      (await call('PUT', '/' + pairing, proof, 'different-owner')).status
    ).toBe(409)
    expect(
      (await call('PUT', '/' + pairing, proof, 'owner', 'cfghjk')).status
    ).toBe(400)
    const clock = vi.spyOn(Date, 'now')
    afterAuthorization = () => clock.mockReturnValue(responseTime + 5 * 60_000)
    const responseTime = Date.now()
    try {
      expect((await call('PUT', '/' + pairing, proof)).status).toBe(409)
    } finally {
      afterAuthorization = undefined
      clock.mockRestore()
    }
    const race = await Promise.all([
      call('PUT', '/' + pairing, proof),
      call('PUT', '/' + pairing, proof),
    ])
    expect(race.map((r) => r.status).sort()).toEqual([201, 409])
    expect(await (await call('GET')).json()).toEqual([
      expect.objectContaining({ id: pairing, name }),
    ])
    expect(await (await call('GET', '', undefined, 'member')).json()).toEqual([
      expect.objectContaining({ id: pairing, name }),
    ])
    expect(
      (await call('DELETE', '/' + pairing, undefined, 'member')).status
    ).toBe(403)
    expect(
      (await call('DELETE', '/' + pairing, undefined, 'owner', 'other')).status
    ).toBe(404)
    expect((await call('DELETE', '/' + pairing)).status).toBe(200)
    expect(await (await call('GET')).json()).toEqual([])
    expect((await call('PUT', '/' + pairing, proof)).status).toBe(409)
  } finally {
    await mf.dispose()
  }
})
