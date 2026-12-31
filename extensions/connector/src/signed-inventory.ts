import { createHash, sign, type KeyObject } from "node:crypto";

type Host = { computerId: string; gatewayId: string; generation: number };
type Gateway = Host & { scope: "gateway" };
type Agent = Host & { scope: "agent"; agentId: string; upstreamAgentId: string };
type Request = { version: 1; accountId: string; challenge: string } & (
  | { target: Gateway; kind: "agents.list" | "node.list" | "plugins.list" }
  | { target: Agent; kind: "skills.status" | "profile.read" }
);
export type Rename = {
  version: 1;
  action: "agent.name" | "agent.picture";
  picture?: string;
  avatar?: string;
  accountId: string;
  target: Agent;
  actorId: string;
  operationId: string;
  grantRevision: string;
  healthRevision: string;
  expectedRevision: string;
  expiresAt: number;
  name: string;
};
type Entry = { name?: string; identity?: { name?: string; avatar?: string } };
type Profile = { entries: Record<string, Entry>; revision: string };
type Authority = Host & {
  accountId: string;
  actorId: string;
  grantRevision: string;
  expiresAt: number;
  online: boolean;
  capabilities: readonly string[];
  agents: readonly { agentId: string; upstreamAgentId: string }[];
};
type Commit = {
  authority: Authority;
  healthRevision: string;
  writable: boolean;
  // Independently retrieved, unconsumed dispatch under the operation lock.
  approved: Rename;
  profile: Profile;
  nextRevision: string;
};
type Snapshot = { observedAt: number; revision: string; value: unknown };
export type ConnectorPort = {
  // Bound to the authenticated caller and this generation's signing key.
  current(): Authority | null;
  now(): number;
  snapshot(method: Request["kind"], params: { agentId?: string }): Promise<Snapshot | null>;
  // The owner locks live grants, health and config, rechecks the deadline at
  // commit and consumes the dispatch atomically with the new config revision.
  // A null callback result must roll back. Never replay on lost acknowledgement.
  commit?(
    operationId: string,
    apply: (state: Commit) => number | null,
  ): Promise<{ revision: string; completedAt: number } | null>;
};

function id(s: unknown): s is string {
  return typeof s === "string" && !!s.trim() && s.length <= 256;
}
function name(s: unknown): s is string {
  return typeof s === "string" && s.trim() === s && /^[^\p{Cc}\p{Zl}\p{Zp}]{1,64}$/u.test(s);
}
function time(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}
function identity(account: string, t: Agent | Gateway) {
  return [
    account,
    t.computerId,
    t.gatewayId,
    t.generation,
    t.scope,
    ...(t.scope === "agent" ? [t.agentId, t.upstreamAgentId] : []),
  ];
}
function allowed(a: Authority | null, account: string, t: Agent | Gateway, now: number): a is Authority {
  if (
    !a ||
    a.online !== true ||
    !time(now) ||
    !time(a.expiresAt) ||
    now >= a.expiresAt ||
    ![a.actorId, a.grantRevision, account, t.computerId, t.gatewayId].every(id) ||
    a.accountId !== account ||
    a.computerId !== t.computerId ||
    a.gatewayId !== t.gatewayId ||
    !Number.isSafeInteger(t.generation) ||
    t.generation <= 0 ||
    a.generation !== t.generation ||
    !a.capabilities.includes("discover")
  )
    return false;
  if (t.scope === "gateway") return true;
  if (t.scope !== "agent" || !id(t.agentId) || !id(t.upstreamAgentId)) return false;
  const matches = a.agents.filter((x) => x.agentId === t.agentId || x.upstreamAgentId === t.upstreamAgentId);
  return (
    matches.length === 1 &&
    matches[0].agentId === t.agentId &&
    matches[0].upstreamAgentId === t.upstreamAgentId
  );
}
function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function rows(v: unknown): Record<string, unknown>[] {
  if (!Array.isArray(v) || v.length > 4096 || !v.every(object)) throw Error("invalid inventory");
  return v;
}
function publicId(v: unknown) {
  if (typeof v !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(v)) throw Error("invalid id");
  return v;
}
// Project before signing. Never transport raw config, runtime paths, errors,
// environment names, install commands, unpaired nodes or hidden skills.
function projection(q: Request, v: unknown) {
  if (!object(v)) return null;
  switch (q.kind) {
    case "agents.list":
      return { agents: rows(v.agents).map((a) => ({ id: publicId(a.id) })) };
    case "node.list":
      return {
        nodes: rows(v.nodes)
          .filter((n) => n.paired === true)
          .map((n) => ({ nodeId: publicId(n.nodeId) })),
      };
    case "plugins.list":
      return {
        plugins: rows(v.plugins)
          .filter((p) => p.installed === true)
          .map((p) => ({
            installed: true,
            id: publicId(p.id),
            enabled: typeof p.enabled === "boolean" ? p.enabled : null,
            origin: p.origin === "bundled" ? "bundled" : "other",
            state: p.state === "error" ? "error" : "unknown",
            runtime: {
              state:
                object(p.runtime) &&
                (p.runtime.state === "active" ||
                  p.runtime.state === "disabled" ||
                  p.runtime.state === "service-failed")
                  ? p.runtime.state
                  : "unknown",
            },
          })),
      };
    case "skills.status":
      if (v.agentId !== q.target.upstreamAgentId) return null;
      return {
        agentId: v.agentId,
        skills: rows(v.skills)
          .filter(
            (s) =>
              // Only keys representable by the console skill inventory.
              typeof s.skillKey === "string" &&
              /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(s.skillKey) &&
              s.blockedByAllowlist === false &&
              s.blockedByAgentFilter === false &&
              (s.modelVisible === true || s.commandVisible === true),
          )
          .map((s) => {
            const missing = s.missing;
            if (!object(missing)) throw Error("invalid skill");
            return {
              skillKey: publicId(s.skillKey),
              blockedByAllowlist: false,
              blockedByAgentFilter: false,
              modelVisible: s.modelVisible === true,
              commandVisible: s.commandVisible === true,
              bundled: s.bundled === true,
              eligible: s.eligible === true,
              disabled: s.disabled !== false,
              source:
                s.source === "openclaw-workspace" || s.source === "openclaw-managed" ? s.source : "other",
              missing: Object.fromEntries(
                ["bins", "anyBins", "env", "config", "os"].map((k) => {
                  const a = missing[k];
                  if (!Array.isArray(a) || a.length > 256 || !a.every((x) => typeof x === "string"))
                    throw Error("invalid requirement");
                  return [k, a.map(() => "")];
                }),
              ),
            };
          }),
      };
    case "profile.read": {
      const key = q.target.upstreamAgentId;
      if (!object(v.entries) || !Object.hasOwn(v.entries, key)) return null;
      const entry = v.entries[key];
      if (!object(entry)) return null;
      const n = object(entry.identity) ? (entry.identity.name ?? entry.name) : entry.name;
      if (n === undefined) return { name: null };
      const picture = object(entry.identity) ? pictureHash(entry.identity.avatar) : undefined;
      return name(n) ? { name: n, ...(picture ? { picture } : {}) } : null;
    }
  }
}

export function pictureHash(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 16000 ||
    !/^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    return;
  const body = value.split(",")[1];
  const bytes = Buffer.from(body, "base64");
  if (bytes.length < 12 || bytes.toString("base64") !== body) return;
  if (
    value.startsWith("data:image/webp")
      ? bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP"
      : value.startsWith("data:image/png")
        ? !body.startsWith("iVBORw0KGgo")
        : !body.startsWith("/9j/")
  )
    return;
  return createHash("sha256").update(value).digest("hex");
}

function matchesName(c: Rename, value: unknown) {
  const result = projection({ ...c, kind: "profile.read", challenge: "local" }, value);
  return (
    result &&
    "name" in result &&
    result.name === c.name &&
    (c.action === "agent.name" || ("picture" in result && result.picture === c.picture))
  );
}
function fields(c: Rename) {
  return [
    "customize.applied.v1",
    c.action,
    ...identity(c.accountId, c.target),
    c.actorId,
    c.operationId,
    c.grantRevision,
    c.healthRevision,
    c.expectedRevision,
    c.expiresAt,
    c.name,
    ...(c.action === "agent.picture" ? [c.picture] : []),
  ];
}

export function signedInventory(port: ConnectorPort, key: KeyObject) {
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") throw Error("invalid signing key");
  const signature = (values: unknown[]) =>
    sign(null, Buffer.from(JSON.stringify(values)), key).toString("base64url");
  return {
    async read(input: Request) {
      const q = structuredClone(input);
      if (q?.version !== 1 || !q.target || !id(q.challenge)) return null;
      const t = q.target;
      const action = q.kind === "agents.list" || q.kind === "node.list" ? "discover" : "agent.open";
      if (
        !(
          t.scope === "agent"
            ? ["skills.status", "profile.read"]
            : ["agents.list", "node.list", "plugins.list"]
        ).includes(q.kind)
      )
        return null;
      const before = port.current();
      if (!allowed(before, q.accountId, t, port.now()) || !before.capabilities.includes(action)) return null;
      const { actorId, grantRevision } = before;
      const snap = await port.snapshot(q.kind, t.scope === "agent" ? { agentId: t.upstreamAgentId } : {});
      if (!snap || !id(snap.revision) || !time(snap.observedAt)) return null;
      let data;
      try {
        data = projection(q, snap.value);
      } catch {
        return null;
      }
      if (!data) return null;
      const body = JSON.stringify(data);
      const after = port.current(),
        now = port.now();
      if (
        !allowed(after, q.accountId, t, now) ||
        after.actorId !== actorId ||
        after.grantRevision !== grantRevision ||
        !after.capabilities.includes(action) ||
        snap.observedAt > now ||
        now - snap.observedAt >= 180000 ||
        Buffer.byteLength(body) > 262144
      )
        return null;
      return {
        observedAt: snap.observedAt,
        revision: snap.revision,
        body,
        signature: signature([
          "customize.read.v1",
          q.kind,
          q.challenge,
          ...identity(q.accountId, t),
          snap.observedAt,
          snap.revision,
          body,
        ]),
      };
    },
    async execute(input: Rename) {
      const c = structuredClone(input);
      if (
        !port.commit ||
        c?.version !== 1 ||
        (c.action === "agent.picture"
          ? !c.picture || pictureHash(c.avatar) !== c.picture
          : c.action !== "agent.name") ||
        c.target?.scope !== "agent" ||
        !name(c.name) ||
        ![c.operationId, c.expectedRevision, c.healthRevision, c.grantRevision, c.actorId].every(id) ||
        !time(c.expiresAt)
      )
        return null;
      function permitted(a: Authority | null, now: number) {
        return (
          allowed(a, c.accountId, c.target, now) &&
          a.actorId === c.actorId &&
          a.grantRevision === c.grantRevision &&
          a.capabilities.includes("agent.edit") &&
          a.capabilities.includes("agent.open") &&
          c.expiresAt <= a.expiresAt &&
          now < c.expiresAt
        );
      }
      if (!permitted(port.current(), port.now())) return null;
      let applied: string | undefined;
      let started = 0;
      const result = await port.commit(c.operationId, (state) => {
        const { authority, approved, profile, nextRevision } = state;
        const now = port.now();
        if (
          applied ||
          !permitted(authority, now) ||
          !permitted(port.current(), now) ||
          state.writable !== true ||
          state.healthRevision !== c.healthRevision ||
          approved.version !== 1 ||
          JSON.stringify(fields(c)) !== JSON.stringify(fields(approved)) ||
          profile.revision !== c.expectedRevision ||
          !id(nextRevision) ||
          nextRevision === profile.revision
        )
          return null;
        const k = c.target.upstreamAgentId;
        if (!Object.hasOwn(profile.entries, k)) return null;
        const entry = profile.entries[k];
        if (c.action === "agent.picture") {
          if ((entry.identity?.name ?? entry.name) !== c.name) return null;
          entry.identity = { ...entry.identity, avatar: c.avatar };
        } else {
          entry.name = c.name;
          entry.identity = { ...entry.identity, name: c.name };
        }
        started = now;
        applied = nextRevision;
        return c.expiresAt;
      });
      if (
        !result ||
        !applied ||
        result.revision !== applied ||
        !time(result.completedAt) ||
        result.completedAt < started ||
        result.completedAt >= c.expiresAt
      )
        return null;
      const read = await port.snapshot("profile.read", { agentId: c.target.upstreamAgentId });
      const now = port.now();
      if (
        !read ||
        !permitted(port.current(), now) ||
        read.revision !== applied ||
        !time(read.observedAt) ||
        read.observedAt < result.completedAt ||
        read.observedAt > now ||
        now - read.observedAt >= 180000 ||
        !matchesName(c, read.value)
      )
        return null;
      return {
        operationId: c.operationId,
        revision: applied,
        completedAt: result.completedAt,
        signature: signature([...fields(c), applied, result.completedAt]),
      };
    },
  };
}
