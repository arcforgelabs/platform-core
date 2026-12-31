import { createHash, createPublicKey, randomUUID, type KeyObject } from "node:crypto";
import { normalizeAgentId } from "openclaw/plugin-sdk/routing";
import { signedInventory, type ConnectorPort } from "./signed-inventory.js";

type Authority = NonNullable<ReturnType<ConnectorPort["current"]>>;
type Method = Parameters<ConnectorPort["snapshot"]>[0];
type Capability = Method | "agent.name" | "agent.picture";
type Profile = { revision: string; observedAt: number; entries: Record<string, unknown> };

export type RuntimeSession = {
  // Supplied by the authenticated request owner, never decoded from params.
  binding: Pick<
    Authority,
    "accountId" | "actorId" | "computerId" | "gatewayId" | "generation" | "grantRevision"
  >;
  signal: AbortSignal;
  signingKey: KeyObject;
  current(): (Authority & { enrolledKey: string; verified: readonly Capability[] }) | null;
  // Optional host extension. Both methods must use the same revision domain.
  // Stock config mutation cannot consume a dispatch atomically.
  atomic?: {
    read(agentId: string): Promise<Profile | null>;
    commit: NonNullable<ConnectorPort["commit"]>;
  };
};

type Runtime = { config: { current(): unknown } };
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Called inside a scoped SDK request. The SDK refuses synthetic callers.
// Never create a background admin client or reuse this binding across requests.
export function connectorRuntime(runtime: Runtime, session: RuntimeSession) {
  const b = { ...session.binding };
  const { signal, signingKey, atomic } = session;
  const key = createPublicKey(signingKey).export({ format: "jwk" }).x;
  function current() {
    const a = session.current();
    if (
      signal.aborted ||
      !a ||
      !key ||
      a.enrolledKey !== key ||
      a.online !== true ||
      a.accountId !== b.accountId ||
      a.actorId !== b.actorId ||
      a.computerId !== b.computerId ||
      a.gatewayId !== b.gatewayId ||
      a.generation !== b.generation ||
      a.grantRevision !== b.grantRevision ||
      !Number.isSafeInteger(a.expiresAt) ||
      a.expiresAt <= Date.now() ||
      !a.capabilities.includes("discover")
    )
      return null;
    return a;
  }
  function admitted(method: Capability) {
    const a = current();
    if (!a?.verified.includes(method)) return false;
    if (method === "agents.list" || method === "node.list") return true;
    return (
      a.capabilities.includes("agent.open") &&
      ((method !== "agent.name" && method !== "agent.picture") || a.capabilities.includes("agent.edit"))
    );
  }
  async function call(method: Exclude<Method, "profile.read">, params: { agentId?: string }) {
    if (!admitted(method)) return null;
    const { dispatchGatewayMethod } = await import("openclaw/plugin-sdk/gateway-method-runtime");
    if (!admitted(method)) return null;
    const observedAt = Date.now();
    const result = await dispatchGatewayMethod(method, params, { timeoutMs: 5000, expectFinal: true });
    if (!result.ok || !admitted(method) || !record(result.payload)) return null;
    // An observation ID is not a compare-and-set revision.
    return { observedAt, revision: randomUUID(), value: result.payload };
  }
  async function listed(agentId: string) {
    const roster = await call("agents.list", {});
    const agents = roster?.value.agents;
    return (
      Array.isArray(agents) &&
      agents.length <= 4096 &&
      agents.filter((x) => record(x) && x.id === agentId).length === 1
    );
  }
  const port: ConnectorPort = {
    current,
    now: Date.now,
    async snapshot(method, params) {
      if (!admitted(method)) return null;
      if (method !== "profile.read" && method !== "skills.status") return call(method, {});
      const id = params.agentId;
      if (!id || !(await listed(id)) || !admitted(method)) return null;
      if (method === "skills.status") return call(method, { agentId: id });
      if (atomic) {
        const p = await atomic.read(id);
        if (!p || !admitted(method)) return null;
        return { observedAt: p.observedAt, revision: p.revision, value: { entries: p.entries } };
      }
      const observedAt = Date.now();
      const cfg = runtime.config.current();
      if (!record(cfg) || !record(cfg.agents) || !record(cfg.agents.entries)) return null;
      // Never accept the SDK's fallback to main or a lossy rewrite. Even a
      // malformed key counts towards ambiguity when it aliases a valid key.
      const keys = Object.keys(cfg.agents.entries).filter((k) => normalizeAgentId(k) === id);
      if (keys.length !== 1 || keys[0].toLowerCase() !== id) return null;
      const entry = cfg.agents.entries[keys[0]];
      if (!record(entry)) return null;
      const identity = record(entry.identity) ? entry.identity : {};
      const revision =
        "readonly-" +
        createHash("sha256")
          .update(JSON.stringify([id, entry.name, identity.name]))
          .digest("base64url");
      return { observedAt, revision, value: { entries: { [id]: entry } } };
    },
  };
  const reader = signedInventory(port, signingKey);
  return {
    async read(q: Parameters<typeof reader.read>[0]) {
      try {
        const input = structuredClone(q);
        const result = await reader.read(input);
        return admitted(input.kind) ? result : null;
      } catch {
        return null;
      }
    },
    async execute(input: Parameters<typeof reader.execute>[0]) {
      if (
        !atomic ||
        typeof input?.expectedRevision !== "string" ||
        input.expectedRevision.startsWith("readonly-") ||
        !admitted(input.action) ||
        !admitted("profile.read")
      )
        return null;
      const c = structuredClone(input);
      const writer = signedInventory(
        {
          ...port,
          async commit(operationId, apply) {
            if (
              !(await listed(c.target.upstreamAgentId)) ||
              !admitted(input.action) ||
              !admitted("profile.read")
            )
              return null;
            return atomic.commit(operationId, (state) => {
              if (!admitted(input.action) || !admitted("profile.read")) return null;
              return apply(state);
            });
          },
        },
        signingKey,
      );
      // Let ambiguous commit/transport failures propagate. Never retry here.
      const receipt = await writer.execute(c);
      return admitted(input.action) && admitted("profile.read") ? receipt : null;
    },
  };
}
