import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { connectorRuntime, type RuntimeSession } from "./connector-runtime.js";
import type { Rename } from "./signed-inventory.js";

const dispatch = vi.hoisted(() => vi.fn());
vi.mock("openclaw/plugin-sdk/gateway-method-runtime", () => ({ dispatchGatewayMethod: dispatch }));

function fixture() {
  const pair = generateKeyPairSync("ed25519");
  const binding = {
    accountId: "a",
    actorId: "u",
    computerId: "c",
    gatewayId: "g",
    generation: 2,
    grantRevision: "g1",
  };
  const target = {
    scope: "agent",
    computerId: "c",
    gatewayId: "g",
    generation: 2,
    agentId: "stable",
    upstreamAgentId: "writer",
  } as const;
  const authority: NonNullable<ReturnType<RuntimeSession["current"]>> = {
    ...binding,
    expiresAt: Date.now() + 60000,
    online: true,
    capabilities: ["discover", "agent.open", "agent.edit"],
    agents: [target],
    enrolledKey: pair.publicKey.export({ format: "jwk" }).x!,
    verified: ["agents.list", "node.list", "plugins.list", "skills.status", "profile.read", "agent.name"],
  };
  const signal = new AbortController();
  const session: RuntimeSession = {
    binding,
    signal: signal.signal,
    signingKey: pair.privateKey,
    current: () => authority,
  };
  const profile = {
    revision: "r1",
    entries: { main: { name: "First" }, writer: { identity: { name: "Second" } } },
  };
  const runtime = { config: { current: () => ({ agents: profile }) } };
  const request = { version: 1, accountId: "a", kind: "profile.read", target, challenge: "q" } as const;
  const command: Rename = {
    version: 1,
    action: "agent.name",
    ...binding,
    target,
    operationId: "op",
    expectedRevision: "r1",
    healthRevision: "h",
    expiresAt: authority.expiresAt - 100,
    name: "New",
  };
  dispatch.mockReset().mockImplementation(async (method: string, params: { agentId?: string }) => {
    if (method === "agents.list")
      return { ok: true, payload: { agents: [{ id: "main" }, { id: "writer" }] } };
    if (method === "skills.status") return { ok: true, payload: { agentId: params.agentId, skills: [] } };
    return { ok: false };
  });
  return {
    pair,
    authority,
    session,
    signal,
    request,
    command,
    profile,
    open: () => connectorRuntime(runtime, session),
  };
}

describe("authenticated runtime", () => {
  it("uses scoped native calls, signs only the selected name and keeps stock config read-only", async () => {
    const { open, request, command, pair, profile } = fixture();
    const api = open();
    const report = await api.read(request);
    if (!report) throw Error("missing report");
    expect(JSON.parse(report.body)).toEqual({ name: "Second" });
    expect(
      verify(
        null,
        Buffer.from(
          JSON.stringify([
            "customize.read.v1",
            "profile.read",
            "q",
            "a",
            "c",
            "g",
            2,
            "agent",
            "stable",
            "writer",
            report.observedAt,
            report.revision,
            report.body,
          ]),
        ),
        pair.publicKey,
        Buffer.from(report.signature, "base64url"),
      ),
    ).toBe(true);
    expect((await api.read(request))?.revision).toBe(report.revision);
    expect(await api.read({ ...request, kind: "skills.status" })).toBeTruthy();
    expect(dispatch).toHaveBeenLastCalledWith(
      "skills.status",
      { agentId: "writer" },
      { timeoutMs: 5000, expectFinal: true },
    );
    expect(await api.execute(command)).toBeNull();
    expect(profile.entries.writer.identity.name).toBe("Second");
  });
  it("rejects unverified methods, wrong keys, expired grants, duplicate IDs and disconnect during dispatch", async () => {
    const { open, request, authority, signal } = fixture();
    const api = open();
    const prior = { ...authority };
    for (const override of [
      { verified: [] },
      { capabilities: ["discover"] },
      { generation: 3 },
      { enrolledKey: "other" },
      { grantRevision: "changed" },
      { online: false },
      { expiresAt: 0 },
    ]) {
      Object.assign(authority, override);
      expect(await api.read(request)).toBeNull();
      Object.assign(authority, prior);
    }
    expect(dispatch).not.toHaveBeenCalled();
    dispatch.mockResolvedValueOnce({ ok: true, payload: { agents: [{ id: "writer" }, { id: "writer" }] } });
    expect(await api.read(request)).toBeNull();
    dispatch.mockRejectedValueOnce(Error("missing request scope"));
    expect(await api.read(request)).toBeNull();
    dispatch.mockImplementationOnce(async () => {
      signal.abort();
      return { ok: true, payload: { agents: [{ id: "writer" }] } };
    });
    expect(await api.read(request)).toBeNull();
  });
  it("accepts a unique case variant but rejects ambiguous keys and fallback aliases", async () => {
    const { session, request } = fixture();
    const entries: Record<string, { name: string }> = { Writer: { name: "Writer" } };
    const api = connectorRuntime({ config: { current: () => ({ agents: { entries } }) } }, session);
    expect(await api.read(request)).toMatchObject({ body: JSON.stringify({ name: "Writer" }) });
    entries.writer = { name: "Shadow" };
    expect(await api.read(request)).toBeNull();
    delete entries.Writer;
    delete entries.writer;
    entries[" writer "] = { name: "Invalid" };
    expect(await api.read(request)).toBeNull();
  });
  it.each([true, false])("returns a receipt only after a matching committed readback (%s)", async (match) => {
    const { session, open, authority, command, profile, request } = fixture();
    let consumed = false;
    session.atomic = {
      read: async () => ({
        ...profile,
        revision: match ? profile.revision : "stale",
        observedAt: Date.now(),
      }),
      commit: async (id, apply) => {
        if (id !== command.operationId || consumed) return null;
        const draft = structuredClone(profile);
        const deadline = apply({
          authority,
          healthRevision: "h",
          approved: command,
          profile: draft,
          writable: true,
          nextRevision: "r2",
        });
        if (!deadline || deadline <= Date.now()) return null;
        Object.assign(profile, draft, { revision: "r2" });
        consumed = true;
        return { completedAt: Date.now(), revision: "r2" };
      },
    };
    const api = open();
    expect(await api.execute({ ...command, expectedRevision: "readonly-r1" })).toBeNull();
    expect(
      await api.execute({ ...command, target: { ...command.target, upstreamAgentId: "main" } }),
    ).toBeNull();
    expect(consumed).toBe(false);
    const receipt = await api.execute(command);
    expect(consumed).toBe(true);
    if (match) {
      expect(receipt).toMatchObject({ operationId: "op", revision: "r2" });
      expect(await api.read(request)).toMatchObject({
        revision: "r2",
        body: JSON.stringify({ name: "New" }),
      });
    } else expect(receipt).toBeNull();
    expect(profile.entries.main.name).toBe("First");
    expect(await api.execute(command)).toBeNull();
  });
  it("rejects an old mapping under lock even if its transaction snapshot still allows it", async () => {
    const { session, open, authority, command, profile } = fixture();
    const prior = structuredClone(authority);
    session.atomic = {
      read: async () => null,
      commit: async (_, apply) => {
        authority.agents = [{ agentId: "stable", upstreamAgentId: "other" }];
        expect(
          apply({
            authority: prior,
            healthRevision: "h",
            approved: command,
            profile,
            writable: true,
            nextRevision: "r2",
          }),
        ).toBeNull();
        return null;
      },
    };
    expect(await open().execute(command)).toBeNull();
    expect(authority.agents[0].upstreamAgentId).toBe("other");
    expect(profile.entries.writer.identity.name).toBe("Second");
  });
  it("requires a live lock, consumes exactly once and never retries a lost acknowledgement", async () => {
    const { session, open, authority, command, profile } = fixture();
    let consumed = false,
      revoke = true;
    session.atomic = {
      read: async () => ({ ...profile, observedAt: Date.now() }),
      commit: async (_, apply) => {
        if (consumed) return null;
        const draft = structuredClone(profile);
        if (revoke) authority.online = false;
        const deadline = apply({
          authority: { ...authority, online: true },
          approved: command,
          healthRevision: "h",
          writable: true,
          profile: draft,
          nextRevision: "r2",
        });
        if (!deadline || deadline <= Date.now()) return null;
        consumed = true;
        Object.assign(profile, draft, { revision: "r2" });
        throw Error("lost acknowledgement");
      },
    };
    const api = open();
    expect(await api.execute(command)).toBeNull();
    expect(consumed).toBe(false);
    revoke = false;
    authority.online = true;
    await expect(api.execute(command)).rejects.toThrow("lost acknowledgement");
    expect(profile.entries.main.name).toBe("First");
    expect(profile.entries.writer.identity.name).toBe("New");
    expect(await api.execute(command)).toBeNull();
  });
});
