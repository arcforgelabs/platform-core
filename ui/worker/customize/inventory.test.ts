import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { editHealth } from '../connector/health-decision'
import { loadCustomize } from './connector'
import {
  draftAgentName,
  readCustomize,
  type CustomizeContext,
} from './inventory'
import {
  advanceRename,
  confirmRename,
  type RenameTransaction,
} from './publication'
import type { SignedSource } from './signed'
import {
  publicationStore,
  reconcileExpired,
  type OperationStorage,
} from './store'
import { previewTemplate, exportTemplate, importTemplate } from './templates'
import { saveVersion, restoreDraft, type VersionStorage } from './versions'

// Only the relevant slice of the dd722eae examples. Reports are synthetic
// because connector v1 has no inventory or exact-agent profile method.
const now = 1800000000000
const org = { version: 1, accountId: 'c00001' } as const
const host = { computerId: 'b00001', gatewayId: 'gw-a', generation: 2 }
const main = {
  ...host,
  scope: 'agent',
  agentId: 'a1',
  upstreamAgentId: 'main',
} as const
const writer = {
  ...host,
  scope: 'agent',
  agentId: 'a2',
  upstreamAgentId: 'writer',
} as const
const access = {
  ...org,
  ...host,
  actorId: 'user-a',
  capabilities: ['discover', 'agent.open', 'agent.edit'],
  grantRevision: 'g1',
  expiresAt: now + 60000,
}
const inventory = { ...org, computer: host, agents: [main, writer] }
const plugin = {
  id: 'shared',
  bundled: true,
  enabled: true,
  status: 'loaded',
  restartRequired: false,
} as const
const skill = {
  id: 'private',
  origin: 'workspace',
  eligible: true,
  missingRequirements: 0,
} as const
const reports = {
  plugins: {
    ...org,
    target: { ...host, scope: 'gateway' as const },
    revision: 'p1',
    observedAt: now,
    data: [plugin],
  },
  skills: {
    ...org,
    target: writer,
    revision: 's1',
    observedAt: now,
    data: [skill],
  },
  profile: {
    ...org,
    target: writer,
    revision: 'r4',
    observedAt: now,
    data: { name: 'Writer' },
  },
}
const ctx: CustomizeContext = {
  ...org,
  actorId: access.actorId,
  enabled: true,
  now,
  access,
  inventory,
  reports,
}
const edit = {
  ...org,
  actorId: access.actorId,
  grantRevision: 'g1',
  target: writer,
  expectedRevision: 'r4',
  name: 'Editor',
}

describe('Customize', () => {
  it('shares the plugin list but clears agent data on a sibling switch', () => {
    expect(readCustomize(ctx, writer)).toMatchObject({
      ok: true,
      target: writer,
      plugins: { data: [plugin] },
      skills: { data: [skill] },
      canManagePlugins: false,
      canManageSkills: false,
      canPublish: false,
    })
    expect(readCustomize(ctx, main)).toMatchObject({
      ok: true,
      target: main,
      plugins: { data: [plugin] },
      skills: null,
      profile: null,
      canDraftName: false,
    })
    expect(draftAgentName(ctx, { ...edit, target: main })).toEqual({
      ok: false,
      code: 'unavailable',
    })
  })

  it('distinguishes unsupported, stale, and confirmed empty inventories', () => {
    expect(readCustomize({ ...ctx, enabled: undefined }, writer)).toEqual({
      ok: false,
      code: 'unavailable',
    })
    expect(readCustomize({ ...ctx, reports: {} }, writer)).toMatchObject({
      plugins: null,
      skills: null,
      canDraftName: false,
    })
    expect(
      readCustomize(
        {
          ...ctx,
          reports: {
            plugins: { ...reports.plugins, observedAt: now - 180000 },
            skills: { ...reports.skills, data: [] },
          },
        },
        writer
      )
    ).toMatchObject({
      plugins: { stale: true },
      skills: { stale: false, data: [] },
    })
  })

  it('withholds metadata on revocation, expiry, ambiguous and mismatched identities', () => {
    for (const override of [
      { access: { ...access, capabilities: [] } },
      { actorId: 'another' },
      { inventory: { ...inventory, accountId: 'c00002' } },
      {
        inventory: {
          ...inventory,
          agents: [writer, { ...main, upstreamAgentId: 'writer' }],
        },
      },
      {
        inventory: {
          ...inventory,
          agents: [writer, { ...writer, upstreamAgentId: 'other' }],
        },
      },
    ])
      expect(readCustomize({ ...ctx, ...override }, writer)).toEqual({
        ok: false,
        code: 'not_found',
      })
    expect(readCustomize(ctx, { ...writer, upstreamAgentId: 'main' })).toEqual({
      ok: false,
      code: 'not_found',
    })
    expect(readCustomize({ ...ctx, now: access.expiresAt }, writer)).toEqual({
      ok: false,
      code: 'expired',
    })
  })

  it('rejects foreign, rebuilt and incorrectly scoped reports independently', () => {
    const mismatched = {
      plugins: { ...reports.plugins, accountId: 'c00002' },
      skills: { ...reports.skills, target: { ...writer, generation: 1 } },
      profile: { ...reports.profile, target: { ...writer, gatewayId: 'gw-b' } },
    }
    expect(
      readCustomize({ ...ctx, reports: mismatched }, writer)
    ).toMatchObject({ ok: true, plugins: null, skills: null, profile: null })
  })

  it('binds only a validated name to the current actor, grant, agent and profile revision', () => {
    expect(draftAgentName(ctx, edit)).toEqual({
      ok: true,
      draft: {
        ...org,
        actorId: 'user-a',
        target: writer,
        grantRevision: 'g1',
        expectedRevision: 'r4',
        patch: { 'agent.name': 'Editor' },
      },
    })
    expect(draftAgentName(ctx, { ...edit, name: 'two\nlines' })).toEqual({
      ok: false,
      code: 'invalid',
    })
    expect(draftAgentName(ctx, { ...edit, expectedRevision: 's1' })).toEqual({
      ok: false,
      code: 'conflict',
      currentRevision: 'r4',
    })
    expect(
      draftAgentName(
        {
          ...ctx,
          access: { ...access, capabilities: ['discover', 'agent.open'] },
        },
        edit
      )
    ).toEqual({ ok: false, code: 'denied' })
    expect(
      draftAgentName(
        { ...ctx, access: { ...access, grantRevision: 'g2' } },
        edit
      )
    ).toEqual({ ok: false, code: 'denied' })
    expect(
      draftAgentName(
        {
          ...ctx,
          reports: {
            profile: { ...reports.profile, observedAt: now - 180000 },
          },
        },
        edit
      )
    ).toEqual({ ok: false, code: 'unavailable' })
  })
})

function database() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(readFileSync('worker/customize/schema.sql', 'utf8'))
  // Reference implementation against the proposed schema only. No
  // production database binding until Access installs 0047/23 and RLS.
  const filter =
    'account_id = ? AND actor_id = ? AND computer_id = ? AND gateway_id = ? AND generation = ? AND agent_id = ? AND upstream_agent_id = ? AND kind = ? AND document_id = ?'
  const db: OperationStorage & VersionStorage = {
    async read(key) {
      return (
        (sqlite
          .prepare(
            'SELECT payload, receipt, stage FROM customize_operations WHERE account_id = ? AND actor_id = ? AND operation_id = ?'
          )
          .get(...key) as Awaited<ReturnType<OperationStorage['read']>>) ?? null
      )
    },
    async reserve(key, t, payload) {
      return (
        sqlite
          .prepare(
            "INSERT INTO customize_operations (account_id, actor_id, operation_id, computer_id, gateway_id, generation, agent_id, upstream_agent_id, payload, stage) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued') ON CONFLICT DO NOTHING"
          )
          .run(
            ...key,
            t.computerId,
            t.gatewayId,
            t.generation,
            t.agentId,
            t.upstreamAgentId,
            payload
          ).changes === 1
      )
    },
    async compareAndSet(key, payload, prior, next, receipt) {
      return (
        sqlite
          .prepare(
            'UPDATE customize_operations SET stage = ?, receipt = ? WHERE account_id = ? AND actor_id = ? AND operation_id = ? AND payload = ? AND stage = ?'
          )
          .run(next, receipt ?? null, ...key, payload, prior).changes === 1
      )
    },
    async append(key, previous, { base, digest, content, createdAt }) {
      sqlite
        .prepare(
          'INSERT INTO customize_versions (account_id,actor_id,computer_id,gateway_id,generation,agent_id,upstream_agent_id,kind,document_id,version,profile_revision,digest,content,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE (SELECT COALESCE(MAX(version),0) FROM customize_versions WHERE ' +
            filter +
            ') = ? ON CONFLICT DO NOTHING'
        )
        .run(
          ...key,
          previous + 1,
          base,
          digest,
          content,
          createdAt,
          ...key,
          previous
        )
      return (
        (sqlite
          .prepare(
            'SELECT version FROM customize_versions WHERE ' +
              filter +
              ' AND profile_revision = ? AND digest = ?'
          )
          .get(...key, base, digest) as { version: number } | undefined) ?? null
      )
    },
    async readVersion(key, version) {
      return (
        (sqlite
          .prepare(
            'SELECT digest,content FROM customize_versions WHERE ' +
              filter +
              ' AND version = ?'
          )
          .get(...key, version) as
          { digest: string; content: string } | undefined) ?? null
      )
    },
  }
  return { db, sqlite }
}

it('rechecks grants after independent scoped connector reads', async () => {
  let current = ctx
  const reader = {
    plugins: async () => reports.plugins,
    skills: async () => {
      throw Error()
    },
    profile: async () => reports.profile,
  }
  expect(
    await loadCustomize(async () => current, writer, reader)
  ).toMatchObject({
    plugins: { data: [plugin] },
    skills: null,
    profile: { revision: 'r4' },
  })
  expect(
    await loadCustomize(async () => current, writer, {
      ...reader,
      skills: async () => {
        current = { ...ctx, access: null }
        return reports.skills
      },
    })
  ).toEqual({ ok: false, code: 'not_found' })
})

it('limits portable profiles and preserves immutable versions across retries', async () => {
  const bytes = (value: unknown) =>
    new TextEncoder().encode(JSON.stringify(value))
  const type = 'application/json'
  expect(
    importTemplate(type, bytes({ version: 1, path: '../test' }))
  ).toBeNull()
  expect(importTemplate(type, new Uint8Array(16385))).toBeNull()
  expect(
    exportTemplate(
      { name: 'Private', overrides: { model: 'public', voice: 'hidden' } },
      new Set(['public'])
    )
  ).toBe('{"version":1,"model":"public"}')
  const source = {
    kind: 'template',
    mediaType: type,
    bytes: bytes({
      version: 1,
      plugins: ['missing'],
      skills: ['private'],
      name: 'Editor',
    }),
  } as const
  expect(
    await previewTemplate(ctx, writer, 'r4', type, source.bytes)
  ).toMatchObject({
    requiredPlugins: ['missing'],
    unavailableSkills: [],
    affectedAgents: ['a1', 'a2'],
    canPublish: false,
  })
  const { db, sqlite } = database()
  try {
    const save = (version: number) =>
      saveVersion(db, ctx, writer, 'r4', 'draft', version, source)
    expect(await save(0)).toMatchObject({ ok: true, version: 1 })
    expect(
      await restoreDraft(db, ctx, writer, 'template', 'draft', 1)
    ).toMatchObject({ ok: true, expectedRevision: 'r4', canPublish: false })
    expect(await save(0)).toMatchObject({ ok: true, version: 1 })
    expect(
      await saveVersion(db, ctx, writer, 'r4', 'draft', 0, {
        ...source,
        bytes: bytes({ version: 1, name: 'Other' }),
      })
    ).toEqual({ ok: false, code: 'conflict' })
    expect(
      await saveVersion(db, ctx, main, 'r4', 'draft', 0, source)
    ).toMatchObject({ ok: false })
  } finally {
    sqlite.close()
  }
})

it('dispatches once and requires matching read-back under fresh Signals and Access', async () => {
  const { db, sqlite } = database()
  try {
    const store = publicationStore(db)
    const draft = draftAgentName(ctx, edit)
    if (!draft.ok) throw Error()
    const change = {
      ...edit,
      operationId: 'op1',
      healthRevision: 'h1',
      expiresAt: now + 30000,
    }
    const op = { change, name: edit.name }
    const signal = {
      ...org,
      target: writer,
      source: 'connector',
      sequence: 21,
      observedAt: now - 1000,
      expiresAt: now + 179000,
      state: 'connected',
      allowedActions: ['agent.edit'],
      reason: 'fresh_report',
      healthRevision: 'h1',
      incidentId: null,
    } as const
    const snapshot = {
      ...org,
      access,
      target: writer,
      enabled: true,
      now,
      inventoryRevision: 'i1',
      maintenanceRevision: 'm1',
      maintenanceClear: true,
      verifiedUntil: now + 60000,
      revision: 'r4',
      evidence: [
        signal,
        { ...signal, source: 'runtime' as const },
        {
          ...signal,
          source: 'probe' as const,
          target: { ...host, scope: 'gateway' as const },
        },
      ],
    }
    const health = await editHealth(snapshot)
    if (!health.healthRevision) throw Error()
    change.healthRevision = health.healthRevision
    const transaction: RenameTransaction = {
      run: async (execute) =>
        execute({
          store,
          fence: {
            transaction: async (_stage, _change, check) => check(snapshot),
          },
          limit: (expiresAt) => {
            if (expiresAt > change.expiresAt) throw Error()
          },
        }),
    }
    const state = {
      ctx,
      signalsEnabled: true,
      exactAgentRename: true,
      evidence: [signal],
    }
    expect(
      await advanceRename(state, draft.draft, op, 'enqueue', transaction)
    ).toMatchObject({ status: 'pending' })
    expect(
      await advanceRename(
        { ...state, evidence: [{ ...signal, observedAt: now - 180000 }] },
        draft.draft,
        op,
        'claim',
        transaction
      )
    ).toMatchObject({ ok: false })
    expect(
      await advanceRename(state, draft.draft, op, 'claim', transaction)
    ).toMatchObject({ status: 'pending' })
    expect(
      await advanceRename(
        { ...state, ctx: { ...ctx, access: null } },
        draft.draft,
        op,
        'dispatch',
        transaction
      )
    ).toMatchObject({ ok: false })
    snapshot.maintenanceRevision = 'm2'
    expect(
      await advanceRename(state, draft.draft, op, 'dispatch', transaction)
    ).toMatchObject({ ok: false, code: 'conflict' })
    snapshot.maintenanceRevision = 'm1'
    snapshot.maintenanceClear = false
    expect(
      await advanceRename(state, draft.draft, op, 'dispatch', transaction)
    ).toMatchObject({ ok: false, code: 'TARGET_READ_ONLY' })
    snapshot.maintenanceClear = true
    expect(
      await advanceRename(state, draft.draft, op, 'dispatch', transaction)
    ).toMatchObject({
      status: 'dispatch',
      command: {
        ...change,
        action: 'agent.name',
        target: writer,
        name: 'Editor',
      },
    })
    expect(
      await advanceRename(state, draft.draft, op, 'dispatch', transaction)
    ).toMatchObject({ status: 'pending' })
    const pair = generateKeyPairSync('ed25519')
    const key = pair.publicKey.export({ format: 'jwk' }).x!
    function signature(fields: (string | number)[]) {
      return sign(
        null,
        Buffer.from(JSON.stringify(fields)),
        pair.privateKey
      ).toString('base64url')
    }
    const fields = [
      org.accountId,
      host.computerId,
      host.gatewayId,
      host.generation,
      'agent',
      writer.agentId,
      writer.upstreamAgentId,
    ]
    const receipt = {
      operationId: 'op1',
      revision: 'r5',
      completedAt: now,
      signature: signature([
        'customize.applied.v1',
        'agent.name',
        ...fields,
        access.actorId,
        'op1',
        'g1',
        change.healthRevision,
        'r4',
        change.expiresAt,
        'Editor',
        'r5',
        now,
      ]),
    }
    let observedAt = now - 1
    let name = 'Editor'
    let reads = 0
    const source: SignedSource = {
      key: async () => key,
      now: () => now,
      read: async ({ challenge, kind }) => {
        reads++
        const body = JSON.stringify({ name })
        return {
          body,
          observedAt,
          revision: 'r5',
          signature: signature([
            'customize.read.v1',
            kind,
            challenge,
            ...fields,
            observedAt,
            'r5',
            body,
          ]),
        }
      },
    }
    const resolve = async () => state
    expect(
      await confirmRename(
        resolve,
        op,
        { ...receipt, revision: 'r6' },
        store,
        source
      )
    ).toMatchObject({ status: 'pending' })
    expect(reads).toBe(0)
    expect(
      await confirmRename(resolve, op, receipt, store, source)
    ).toMatchObject({ status: 'pending' })
    observedAt = now
    name = 'Other'
    expect(
      await confirmRename(resolve, op, receipt, store, source)
    ).toMatchObject({ status: 'pending' })
    name = 'Editor'
    let refreshed = false
    expect(
      await confirmRename(
        async () => {
          if (refreshed) return { ...state, ctx: { ...ctx, access: null } }
          refreshed = true
          return state
        },
        op,
        receipt,
        store,
        source
      )
    ).toMatchObject({ ok: false })
    const command = { ...change, action: 'agent.name' as const }
    const profile = {
      entries: { main: { name: 'First' }, writer: { name: 'Original' } },
      revision: 'r4',
    }
    const authority = { ...access, online: true, agents: [main, writer] }
    let writable = false,
      committed = false
    // The isolated UI build contains no extension sources. Exercise the
    // actual producer at test time against the consumer's wire contract.
    const { signedInventory } = await vi.importActual<{
      signedInventory(
        port: {
          current(): typeof authority
          now(): number
          snapshot(
            method: string,
            params: { agentId?: string }
          ): Promise<{
            observedAt: number
            revision: string
            value: typeof profile
          }>
          commit(
            id: string,
            apply: (locked: {
              authority: typeof authority
              healthRevision: string
              writable: boolean
              approved: typeof command
              profile: typeof profile
              nextRevision: string
            }) => number | null
          ): Promise<{ revision: string; completedAt: number } | null>
        },
        key: typeof pair.privateKey
      ): {
        execute(
          input: Omit<typeof command, 'target'> & {
            target: typeof main | typeof writer
          }
        ): Promise<typeof receipt | null>
        read: SignedSource['read']
      }
    }>('../../../extensions/connector/src/signed-inventory')
    const connector = signedInventory(
      {
        current: () => authority,
        now: () => now,
        snapshot: async (method, params) => {
          expect(method).toBe('profile.read')
          expect(params).toEqual({ agentId: 'writer' })
          return { observedAt: now, revision: profile.revision, value: profile }
        },
        commit: async (_, apply) => {
          if (committed) return null
          if (
            !apply({
              authority,
              healthRevision: change.healthRevision,
              writable,
              approved: command,
              profile,
              nextRevision: 'r5',
            })
          )
            return null
          committed = true
          profile.revision = 'r5'
          return { revision: 'r5', completedAt: now }
        },
      },
      pair.privateKey
    )
    expect(await connector.execute(command)).toBeNull()
    writable = true
    authority.online = false
    expect(await connector.execute(command)).toBeNull()
    authority.online = true
    expect(await connector.execute({ ...command, target: main })).toBeNull()
    expect(
      await connector.execute({ ...command, name: 'Unapproved' })
    ).toBeNull()
    expect(
      await connector.execute({ ...command, grantRevision: 'old' })
    ).toBeNull()
    expect(profile.entries.writer.name).toBe('Original')
    const actual = await connector.execute(command)
    expect(actual).toEqual(receipt)
    expect(profile.entries.main.name).toBe('First')
    expect(await connector.execute(command)).toBeNull()
    if (!actual) throw Error()
    expect(
      await confirmRename(resolve, op, actual, store, {
        ...source,
        read: connector.read,
      })
    ).toMatchObject({
      status: 'applied',
      result: { appliedRevision: 'r5', target: writer },
    })
    expect(
      await advanceRename(state, draft.draft, op, 'enqueue', transaction)
    ).toMatchObject({ status: 'applied' })
  } finally {
    sqlite.close()
  }
})

it('releases expired claims but retains uncertain dispatches until verified reconciliation', async () => {
  const { db, sqlite } = database()
  try {
    const store = publicationStore(db)
    const op = {
      change: {
        ...edit,
        healthRevision: 'h1',
        operationId: 'op1',
        expiresAt: now,
      },
      name: 'Editor',
    }
    await store.transition(op, 'enqueue')
    await store.transition(op, 'claim')
    expect(await reconcileExpired(db, op, now - 1)).toBe(false)
    expect(await reconcileExpired(db, op, now)).toBe(true)
    const other = { ...op, change: { ...op.change, operationId: 'op2' } }
    expect(await store.transition(other, 'enqueue')).toBe('accepted')
    await store.transition(other, 'claim')
    await store.transition(other, 'dispatch')
    expect(await reconcileExpired(db, other, now)).toBe(false)
    const proof = {
      ...org,
      actorId: access.actorId,
      operationId: 'op2',
      target: writer,
      outcome: { status: 'applied', revision: 'r5' } as const,
      completedAt: now - 1,
      observedAt: now,
      revision: 'r5',
      name: 'Editor',
    }
    expect(
      await reconcileExpired(db, other, now, { ...proof, target: main })
    ).toBe(false)
    expect(await reconcileExpired(db, other, now, proof)).toBe(true)
    expect(await store.lookup(other)).toMatchObject({ appliedRevision: 'r5' })
    const next = { ...other, change: { ...other.change, operationId: 'op3' } }
    for (const stage of ['enqueue', 'claim', 'dispatch'] as const)
      await store.transition(next, stage)
    expect(
      await reconcileExpired(db, next, now, {
        ...proof,
        operationId: 'op3',
        revision: 'r6',
        name: 'Later',
      })
    ).toBe(true)
    expect(await store.lookup(next)).toBe('conflict')
    expect(
      await store.transition(
        { ...next, change: { ...next.change, operationId: 'op4' } },
        'enqueue'
      )
    ).toBe('accepted')
  } finally {
    sqlite.close()
  }
})
