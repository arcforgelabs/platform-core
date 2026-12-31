import { FIELDS } from '../connector/contract'
import { verifyLocalProof } from '../local-gateway-proof'
import type { CustomizeReader } from './connector'
import { connectorReader } from './native'
import { importTemplate, type AgentProfile } from './templates'

type Request<K extends keyof CustomizeReader> = Parameters<
  NonNullable<CustomizeReader[K]>
>[0]
type AgentRequest = Request<'profile'>
type Query = Request<'plugins'> | AgentRequest
type Read =
  | ({
      kind: 'plugins.list' | 'agents.list' | 'node.list'
    } & Request<'plugins'>)
  | ({ kind: 'skills.status' | 'profile.read' } & AgentRequest)

type Reply = {
  observedAt: number
  revision: string
  body: string
  signature: string
}

// This is an opt-in consumer, not a v1 field or a key enrollment path.
// Resolve the trusted key from the authenticated computer and generation.
// The transport must not accept a key, authority or clock from the reply.
export type SignedSource = {
  key: (query: Query) => Promise<string | null>
  read: (query: Read & { challenge: string }) => Promise<Reply | null>
  now: () => number
}

export function identity({ accountId, target: t }: Query) {
  return [
    accountId,
    t.computerId,
    t.gatewayId,
    t.generation,
    t.scope,
    ...(t.scope === 'agent' ? [t.agentId, t.upstreamAgentId] : []),
  ]
}

export async function verifyInventory(source: SignedSource, query: Read) {
  const key = await source.key(query)
  if (!key) return
  const challenge = crypto.randomUUID()
  const fields = [
    'customize.read.v1',
    query.kind,
    challenge,
    ...identity(query),
  ]
  const reply = await source.read({ ...query, challenge })
  if (!reply) return
  const { observedAt, revision, body, signature } = reply
  if (
    typeof signature !== 'string' ||
    signature.length !== 86 ||
    typeof revision !== 'string' ||
    !revision.trim() ||
    revision.length > 256 ||
    !Number.isSafeInteger(observedAt) ||
    observedAt < 0 ||
    typeof body !== 'string' ||
    body.length > 262144 ||
    new TextEncoder().encode(body).length > 262144
  )
    return
  if (
    (await source.key(query)) !== key ||
    !(await verifyLocalProof(key, signature, [
      ...fields,
      observedAt,
      revision,
      body,
    ]))
  )
    return
  const now = source.now()
  if (
    !Number.isSafeInteger(now) ||
    observedAt > now ||
    now - observedAt >= 180000
  )
    return
  try {
    return { revision, observedAt, reply: JSON.parse(body) as unknown }
  } catch {
    return
  }
}

function profile(input: unknown): AgentProfile | undefined {
  if (
    !input ||
    typeof input !== 'object' ||
    !('name' in input) ||
    (input.name !== null &&
      (typeof input.name !== 'string' ||
        !FIELDS['agent.name'].check(input.name, 'console')))
  )
    return
  // An existing unnamed entry has a revision and can receive its first name.
  const result: AgentProfile = { name: input.name ?? '' }
  if ('picture' in input) {
    if (
      typeof input.picture !== 'string' ||
      !/^[a-f0-9]{64}$/.test(input.picture)
    )
      return
    result.picture = input.picture
  }
  for (const field of ['defaults', 'overrides'] as const) {
    if (!Object.hasOwn(input, field)) continue
    const values = (input as Record<string, unknown>)[field]
    if (
      !values ||
      typeof values !== 'object' ||
      Array.isArray(values) ||
      Object.keys(values).some(
        (k) => !['model', 'voice', 'tools', 'skills', 'avatar'].includes(k)
      )
    )
      return
    if (!Object.keys(values).length) {
      result[field] = {}
      continue
    }
    const settings = importTemplate(
      'application/json',
      new TextEncoder().encode(JSON.stringify({ version: 1, ...values }))
    )
    if (!settings) return
    result[field] = settings
  }
  return result
}

export function signedReader(source: SignedSource): CustomizeReader {
  return connectorReader({
    async listPlugins(request) {
      const snapshot = await verifyInventory(source, {
        ...request,
        kind: 'plugins.list',
      })
      return snapshot && { ...request, ...snapshot }
    },
    async skillStatus(request) {
      const snapshot = await verifyInventory(source, {
        ...request,
        kind: 'skills.status',
      })
      return snapshot && { ...request, ...snapshot }
    },
    async profile(request) {
      const snapshot = await verifyInventory(source, {
        ...request,
        kind: 'profile.read',
      })
      if (!snapshot) return
      const data = profile(snapshot.reply)
      if (data)
        return {
          ...request,
          observedAt: snapshot.observedAt,
          revision: snapshot.revision,
          data,
        }
    },
  })
}
