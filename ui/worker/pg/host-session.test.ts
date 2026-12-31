import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { storedBilling } from '../billing/store'
import { pgDatabase } from '../db'
import { persistentHost } from '../gateways/host-session'
import { handleApi, type Env } from '../index'
import type { AccountsDirectory } from '../keycloak'
import { gatewayTransaction } from './operations'
import { testPools } from './test-pool'

it('uses Console ownership and verified machine identity across database restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-orders-'))
  const account = 'c00001',
    ownerId = 'owner',
    clientId = 'test-device',
    computerId = crypto.randomUUID()
  const teamDomain = 'https://access.example',
    audience = 'test-host-app'
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const keys = createLocalJWKSet({
    keys: [{ ...(await exportJWK(publicKey)), kid: 'one', alg: 'RS256' }],
  })
  const token = (
    client = clientId,
    aud = audience,
    email = '',
    expires = '10m'
  ) =>
    new SignJWT({ common_name: client, email })
      .setProtectedHeader({ alg: 'RS256', kid: 'one' })
      .setIssuer(teamDomain)
      .setAudience(aud)
      .setExpirationTime(expires)
      .sign(privateKey)
  const jwt = await token()
  const assignment = {
    accountId: account,
    clientId,
    ownerId,
    computerId,
    generation: 1,
    label: 'Office PC',
  }
  let active = true,
    owner = true
  let pools = await testPools(dir)
  function open() {
    const billing = storedBilling(
      pgDatabase(pools.system, { role: 'system' }),
      account,
      'test:c00001:cus_a',
      {
        authorized: async () => active && owner,
        canReadHostReceipt: async () => owner,
        webhookSecret: crypto.randomUUID(),
        price: async () => {
          throw Error('VPS charge')
        },
        localTerms: async () => ({
          priceId: 'local',
          amountMinor: 0,
          recurringMinor: 0,
          currency: 'AUD',
          usageTerms: 'Local',
          validUntil: Date.now() + 60000,
        }),
        settledInvoice: async () => null,
        entitled: async () => true,
      }
    )
    return persistentHost(account, pools.system, {
      access: { teamDomain, audience, keys },
      assignments: async () => (active && owner ? [assignment] : []),
      billing,
      allowed: async () => true,
      local: { allowed: async () => true, reserve: async () => 'b00001' },
      current: async () => true,
      directory: async () => ({
        source: { kind: 'template', id: 'default', revision: '1' },
        grantRevision: '1',
        computers: [
          { computerId, generation: 1, label: 'Office PC', offerId: 'team' },
        ],
      }),
      dispatch: async () => {},
      inspect: async () => 'pending',
      verify: async () => null,
    })
  }
  let host = open()
  const relay = (action: string, auth = jwt, body?: unknown) =>
    host.relay(
      new Request(teamDomain + '/host/' + action, {
        method: 'POST',
        headers: { 'cf-access-jwt-assertion': auth },
        body: JSON.stringify(body),
      })
    )
  const origin = 'https://console.example'
  const api = (body?: unknown, actor = ownerId) =>
    handleApi(
      new Request(origin + '/api/accounts/' + account + '/host-orders', {
        method: body ? 'POST' : 'GET',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { CONSOLE_ORIGIN: origin, ARC_FORGE_HOST: host.orders } as unknown as Env,
      {
        directory: {
          roleOf: async () => (owner ? 'owner' : 'member'),
        } as unknown as AccountsDirectory,
        verify: async () => ({
          uid: actor,
          email: 'owner@example.org',
          orgs: [],
          name: 'Owner',
        }),
      }
    )
  async function restart() {
    await pools.pg.close()
    pools = await testPools(dir)
    host = open()
  }
  try {
    for (const invalid of [
      '',
      await token(clientId, 'box'),
      await token(clientId, audience, 'human@example.org'),
      await token(clientId, audience, '', '-1s'),
    ]) {
      expect((await relay('sign-in', invalid)).status).toBe(401)
    }
    expect((await relay('sign-in', await token('other'))).status).toBe(403)
    assignment.accountId = 'c00002'
    expect((await relay('sign-in')).status).toBe(403)
    assignment.accountId = account
    expect((await relay('poll')).status).toBe(403)
    const pending = await (
      await relay('sign-in')
    ).json<{ code: string; expiresAt: number }>()
    const catalog = async () =>
      (await api()).json<{ signIns: { id: string }[]; computers: unknown[] }>()
    const initial = await catalog()
    expect(initial.computers).toHaveLength(0)
    const id = initial.signIns[0].id
    expect(initial.signIns[0]).not.toHaveProperty('code')
    const confirm = { action: 'confirm-computer', id, code: pending.code }
    expect((await api({ ...confirm, code: undefined })).status).toBe(400)
    expect((await api(confirm, 'other')).status).toBe(403)
    owner = false
    expect((await api(confirm)).status).toBe(403)
    owner = true
    const wrong = pending.code === 'deadbeef' ? 'beefdead' : 'deadbeef'
    for (let i = 0; i < 5; i++)
      expect((await api({ ...confirm, code: wrong })).status).toBe(403)
    await restart()
    expect((await api(confirm)).status).toBe(403)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(pending.expiresAt)
    try {
      expect((await api(confirm)).status).toBe(409)
      expect((await relay('sign-in')).status).toBe(200)
    } finally {
      clock.mockRestore()
    }
    await restart()
    const fresh = (await catalog()).signIns[0].id
    expect(fresh).not.toBe(id)
    const current = await (await relay('sign-in')).json<{ code: string }>()
    expect(
      (await api({ ...confirm, id: fresh, code: current.code })).status
    ).toBe(200)
    expect((await catalog()).computers).toHaveLength(1)
    expect(await (await relay('sign-in')).json()).toMatchObject({
      state: 'connected',
      computerId,
    })
    const offer = await (
      await api({
        action: 'quote',
        source: { kind: 'template', id: 'default', revision: '1' },
        grantRevision: '1',
        requestId: crypto.randomUUID(),
        name: 'Scout',
        placement: {
          kind: 'local',
          computerId,
          generation: 1,
          offerId: 'team',
        },
      })
    ).json<{ orderId: string; quoteRevision: string }>()
    expect(
      await (
        await api({
          action: 'accept',
          orderId: offer.orderId,
          revision: offer.quoteRevision,
        })
      ).json()
    ).toBe('accepted')
    const tick = () => host.advance(account, offer.orderId)
    await tick()
    await tick()
    const poll = async () =>
      (await relay('poll')).json<{
        order: Parameters<typeof host.allocator.authorize>[0]
      }>()
    const { order } = await poll()
    expect(order).toMatchObject({
      account_id: account,
      box_id: 'b00001',
      computer_id: computerId,
    })
    await restart()
    expect((await poll()).order).toEqual(order)
    expect(
      (await relay('staged', jwt, { ...order, box_id: 'b00002' })).status
    ).toBe(409)
    owner = false
    expect((await relay('poll')).status).toBe(403)
    owner = true
    expect((await relay('staged', jwt, order)).status).toBe(200)
    await restart()
    expect((await poll()).order).toBeNull()
    expect(await host.allocator.authorize(order)).toEqual(order)
    active = false
    await expect(host.allocator.authorize(order)).rejects.toThrow('denied')
    expect((await relay('poll')).status).toBe(403)
    active = true
    assignment.generation++
    expect((await relay('poll')).status).toBe(403)
    expect((await catalog()).computers).toHaveLength(0)
    await expect(
      gatewayTransaction(
        pools.system,
        'c00002'
      )((tx) => tx.get(JSON.stringify(['job', account, offer.orderId])))
    ).rejects.toThrow('denied')
  } finally {
    await pools.pg.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 60000)
