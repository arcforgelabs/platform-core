import { createHash, generateKeyPairSync } from "node:crypto";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { expect, it, vi } from "vitest";
import { registerInventory, type HostAdmission } from "./inventory-registration.js";
import type { Rename } from "./signed-inventory.js";

const file = vi.hoisted(() => ({ snapshot: {} as Record<string, unknown> }));
vi.mock("openclaw/plugin-sdk/config-mutation", () => ({
  readConfigFileSnapshotForWrite: async () => file,
}));

vi.mock("openclaw/plugin-sdk/gateway-method-runtime", () => ({
  dispatchGatewayMethod: async () => ({ ok: true, payload: { agents: [{ id: "main" }, { id: "writer" }] } }),
}));

it("registers only admitted RPCs and guards the name and cursor at the same publication point", async () => {
  const pair = generateKeyPairSync("ed25519");
  const target = {
    computerId: "box",
    gatewayId: "gateway",
    generation: 2,
    scope: "agent",
    agentId: "stable",
    upstreamAgentId: "writer",
  } as const;
  const binding = { ...target, actorId: "u", accountId: "acct", grantRevision: "g1" };
  const authority = {
    ...binding,
    enrolledKey: pair.publicKey.export({ format: "jwk" }).x!,
    expiresAt: Date.now() + 60000,
    online: true,
    verified: ["agents.list", "profile.read", "agent.name", "agent.picture"] as const,
    capabilities: ["discover", "agent.open", "agent.edit"],
    agents: [target],
  };
  const command: Rename = {
    ...binding,
    target,
    action: "agent.name",
    version: 1,
    name: "Editor",
    operationId: "op",
    expectedRevision: "pending",
    expiresAt: authority.expiresAt,
    healthRevision: "h",
  };
  let live = true,
    rotate = false,
    revision = "e1",
    lose = false,
    include = false,
    commits = 0;
  const access: HostAdmission = {
    verifiedRequests: false,
    resolve: async () => ({
      binding,
      signal: new AbortController().signal,
      signingKey: pair.privateKey,
      current: () => authority,
      currentEnrollment: () => ({ revision, expiresAt: authority.expiresAt }),
      dispatch: (id) =>
        id !== "op"
          ? null
          : {
              approved: command,
              enrollmentRevision: "e1",
              healthRevision: "h",
              writable: true,
              assertCurrent() {
                if (!live) throw Error("revoked");
              },
            },
    }),
  };
  let cfg = {
    agents: {
      entries: {
        main: { name: "First" },
        writer: { name: "Writer", identity: { name: "Writer", emoji: "x" } },
      },
    },
    plugins: { entries: { "arcforgelabs-connector": { config: { profileCursor: "a".repeat(64) } } } },
  };
  file.snapshot = { exists: true, valid: true, path: "config", hash: "before", config: cfg };
  const runtimeSnapshot = structuredClone(cfg);
  const registerGatewayMethod = vi.fn();
  const api = {
    registerGatewayMethod,
    runtime: {
      config: {
        current: () => runtimeSnapshot,
        mutateConfigFile: async ({
          mutate,
          writeOptions,
        }: Parameters<OpenClawPluginApi["runtime"]["config"]["mutateConfigFile"]>[0]) => {
          const draft = structuredClone(cfg);
          await mutate(draft as never, {
            snapshot: { exists: true, valid: true, includedPaths: include ? ["include"] : [] } as never,
            previousHash: "before",
          });
          if (lose) live = false;
          if (rotate) revision = "e2";
          writeOptions?.assertCurrent?.();
          cfg = draft;
          commits++;
          file.snapshot = { ...file.snapshot, hash: "after", config: cfg };
          return { path: "config", previousHash: "before", persistedHash: "after" };
        },
      },
    },
  } as unknown as OpenClawPluginApi;
  registerInventory(api, access);
  expect(registerGatewayMethod).not.toHaveBeenCalled();
  access.verifiedRequests = true;
  registerInventory(api, access);
  expect(registerGatewayMethod).toHaveBeenCalledTimes(1);
  expect(registerGatewayMethod.mock.calls[0][2]).toEqual({
    scope: "operator.read",
    profileAccess: "required",
  });
  registerGatewayMethod.mockClear();
  access.verifiedAtomicRoot = true;
  registerInventory(api, access);
  expect(registerGatewayMethod.mock.calls[1][2]).toEqual({
    scope: "operator.write",
    profileAccess: "required",
  });
  async function request(method: string, params: unknown) {
    const respond = vi.fn();
    const handler = registerGatewayMethod.mock.calls.find(([m]) => m === method)![1];
    await handler({ client: {}, params, assertHandlerCurrent: () => {}, respond });
    return respond.mock.calls[0][1];
  }
  const read = () =>
    request("arcforge.inventory.read", {
      version: 1,
      kind: "profile.read",
      accountId: "acct",
      target,
      challenge: "test",
    });
  const rename = () => request("arcforge.inventory.rename", { operationId: "op", enrollmentRevision: "e1" });
  command.expectedRevision = (await read()).revision;
  expect(await request("arcforge.inventory.rename", { operationId: "op", name: "Other" })).toBeNull();
  include = true;
  expect(await rename()).toBeNull();
  include = false;
  rotate = true;
  expect(await rename()).toBeNull();
  expect(await rename()).toBeNull();
  rotate = false;
  revision = "e1";
  lose = true;
  expect(await rename()).toBeNull();
  lose = false;
  live = true;
  expect(commits).toBe(0);
  const receipt = await rename();
  expect(receipt).toMatchObject({ operationId: "op", revision: (await read()).revision });
  expect(cfg.agents.entries).toEqual({
    main: { name: "First" },
    writer: { name: "Editor", identity: { name: "Editor", emoji: "x" } },
  });
  expect(cfg.plugins.entries["arcforgelabs-connector"].config.profileCursor).not.toBe("a".repeat(64));
  expect(await rename()).toBeNull();
  expect(commits).toBe(1);

  command.action = "agent.picture";
  command.avatar =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  command.expectedRevision = receipt.revision;
  const picture = () =>
    request("arcforge.inventory.picture", { operationId: "op", enrollmentRevision: "e1" });
  command.picture = "a".repeat(64);
  expect(await picture()).toBeNull();
  command.picture = createHash("sha256").update(command.avatar).digest("hex");
  expect(await rename()).toBeNull();
  expect(commits).toBe(1);
  expect(await picture()).toMatchObject({ operationId: "op" });
  expect(JSON.parse((await read()).body)).toEqual({ name: "Editor", picture: command.picture });
  expect(cfg.agents.entries.writer.identity).toEqual({ name: "Editor", emoji: "x", avatar: command.avatar });
  expect(cfg.agents.entries.main).toEqual({ name: "First" });
  expect(await picture()).toBeNull();
  expect(commits).toBe(2);
});
