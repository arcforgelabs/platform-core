import { ACCOUNT_ID } from '../access'
import { authorize } from '../authz'
import { verifyLocalProof } from '../local-gateway-proof'
import {
  type RemoteRow,
  ENROLLMENT_ID,
  changeRemote,
  pilotRow,
  remoteReadyFor,
} from '../self-hosted'
import { json, type Route } from './context'

const route =
  /^\/api\/accounts\/([a-zA-Z0-9_-]+)\/local-gateways(?:\/([0-9a-f-]{36})(?:\/(remote|open))?)?$/

export const handleLocalGateways: Route = async (request, ctx) => {
  const match = route.exec(ctx.url.pathname)
  if (!match) return null
  const [, account, id, action] = match
  const { data, dir, identity } = ctx
  if (
    !data ||
    !dir ||
    !identity.uid ||
    !ACCOUNT_ID.test(account) ||
    (id && !ENROLLMENT_ID.test(id))
  )
    return json({ error: 'not found' }, 404)
  const routes =
    ctx.selfHosted?.filter((route) => route.account === account) ?? []

  if (action) {
    const pilot = routes.find((route) => route.id === id)
    if (!pilot) return json({ error: 'not found' }, 404)
    const eligible = identity.email.toLowerCase() === pilot.email
    await authorize(dir, identity, account, 'local-gateways.manage')
    const db = await data.forAccount(account)
    if (action === 'open' && request.method === 'GET') {
      const row = await pilotRow(db, pilot)
      if (
        !eligible ||
        row?.remote_owner !== identity.uid ||
        !remoteReadyFor(row)
      )
        return json({ error: 'Remote access is unavailable.' }, 409)
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://${pilot.hostname}/`,
          'cache-control': 'no-store',
        },
      })
    }
    if (action === 'remote' && request.method === 'PUT') {
      const body: unknown = await request.json().catch(() => null)
      if (
        !body ||
        typeof body !== 'object' ||
        !('enabled' in body) ||
        typeof body.enabled !== 'boolean' ||
        !('revision' in body) ||
        typeof body.revision !== 'number' ||
        !Number.isSafeInteger(body.revision) ||
        body.revision < 0
      )
        return json({ error: 'Send an enabled setting and revision.' }, 400)
      if (body.enabled && !eligible)
        return json(
          { error: 'This Gateway is set up for a different Owner.' },
          403
        )
      const result = await changeRemote(
        db,
        pilot,
        body.enabled ? identity.uid : null,
        body.revision
      )
      if (result === 'missing') return json({ error: 'not found' }, 404)
      if (result === 'conflict')
        return json(
          { error: 'Remote access changed. Check its status and try again.' },
          409
        )
      return json({ enabled: body.enabled })
    }
    return json({ error: 'method not allowed' }, 405)
  }

  if (request.method === 'GET' && !id) {
    const role = await authorize(dir, identity, account, 'boxes.read')
    const db = await data.forAccount(account)
    const { results } = await db
      .prepare(
        !routes.length
          ? 'SELECT id, name, paired_at FROM local_gateways WHERE account_id = ? AND revoked_at IS NULL ORDER BY paired_at DESC'
          : 'SELECT id, name, paired_at, connector_key, remote_owner, remote_revision, remote_changed_at, rpc_seen_at, tunnel_seen_at, remote_seen_at FROM local_gateways WHERE account_id = ? AND revoked_at IS NULL ORDER BY paired_at DESC'
      )
      .bind(account)
      .all<
        RemoteRow & {
          connector_key: string
          id: string
          name: string
          paired_at: number
        }
      >()
    const byId = new Map(routes.map((route) => [route.id, route]))
    return json(
      results.map(({ id, name, paired_at, ...row }) => {
        const gateway = { id, name, paired_at }
        const route = byId.get(id)
        if (!route) return gateway
        const eligible = identity.email.toLowerCase() === route.email
        const readyForMs = remoteReadyFor(row)
        return {
          ...gateway,
          ...(role === 'owner' && eligible
            ? { connectorPublicKey: row.connector_key }
            : {}),
          remote: {
            status: row.remote_owner
              ? readyForMs > 0
                ? 'ready'
                : 'unavailable'
              : row.remote_changed_at
                ? 'paused'
                : 'disabled',
            lastSeen: row.remote_seen_at,
            revision: row.remote_revision,
            readyForMs,
            canManage:
              role === 'owner' && Boolean(eligible || row.remote_owner),
            canOpen:
              readyForMs > 0 &&
              eligible &&
              role === 'owner' &&
              row.remote_owner === identity.uid,
            enabled: !!row.remote_owner,
          },
        }
      })
    )
  }
  if (request.method === 'POST' && !id) {
    await authorize(dir, identity, account, 'local-gateways.manage')
    const db = await data.forAccount(account)
    const now = Date.now()
    const pairing = crypto.randomUUID()
    await db
      .prepare(
        'DELETE FROM local_gateway_pairings WHERE expires_at <= ? AND id NOT IN (SELECT id FROM local_gateways)'
      )
      .bind(now)
      .run()
    await db
      .prepare(
        'INSERT INTO local_gateway_pairings (id, account_id, owner_id, expires_at) VALUES (?, ?, ?, ?)'
      )
      .bind(pairing, account, identity.uid, now + 5 * 60_000)
      .run()
    return json({ pairing, account }, 201)
  }
  if (request.method === 'PUT' && id) {
    await authorize(dir, identity, account, 'local-gateways.manage')
    const db = await data.forAccount(account)
    let key: string
    let name: string
    try {
      const proof = (await request.json()) as Record<string, unknown>
      if (
        proof.version !== 1 ||
        typeof proof.key !== 'string' ||
        typeof proof.signature !== 'string' ||
        typeof proof.name !== 'string' ||
        !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,63}$/.test(proof.name)
      )
        return json({ error: 'Invalid pairing response.' }, 400)
      key = proof.key
      name = proof.name
      if (
        !(await verifyLocalProof(key, proof.signature, [
          'arcforge-local-v1',
          account,
          id,
          name,
        ]))
      )
        return json({ error: 'Invalid pairing response.' }, 400)
    } catch {
      return json({ error: 'Invalid pairing response.' }, 400)
    }
    const now = Date.now()
    const result = await db
      .prepare(
        `INSERT INTO local_gateways
        (id, account_id, name, connector_key, paired_at)
       SELECT id, account_id, ?, ?, ? FROM local_gateway_pairings
       WHERE id = ? AND account_id = ? AND owner_id = ? AND expires_at > ?
       ON CONFLICT DO NOTHING`
      )
      .bind(name, key, now, id, account, identity.uid, now)
      .run()
    if (!result.meta.changes)
      return json(
        {
          error:
            'Pairing expired or already used, or this connector is already paired.',
        },
        409
      )
    return json({ id, name, paired_at: now }, 201)
  }
  if (request.method === 'DELETE' && id) {
    await authorize(dir, identity, account, 'local-gateways.manage')
    const db = await data.forAccount(account)
    const result = await db
      .prepare(
        'UPDATE local_gateways SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL'
      )
      .bind(Date.now(), id, account)
      .run()
    if (!result.meta.changes) return json({ error: 'not found' }, 404)
    return json({ disconnected: true })
  }
  return json({ error: 'method not allowed' }, 405)
}
