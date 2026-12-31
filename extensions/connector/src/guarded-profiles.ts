import { createHash, createPublicKey, randomBytes } from "node:crypto";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { normalizeAgentId } from "openclaw/plugin-sdk/routing";
import type { RuntimeSession } from "./connector-runtime.js";
import { pictureHash, type Rename } from "./signed-inventory.js";

type Config = OpenClawPluginApi["runtime"]["config"];
type Atomic = NonNullable<RuntimeSession["atomic"]>;
type Entry = { name?: string; identity?: { name?: string; avatar?: string } };
type Root = {
  agents?: { entries?: Record<string, Entry> };
  plugins?: { entries?: Record<string, { config?: Record<string, unknown> }> };
};
export type Dispatch = {
  enrollmentRevision: string;
  approved: Rename;
  healthRevision: string;
  writable: boolean;
  // Live, synchronous grant/health/approval fence held through publication.
  assertCurrent(): void;
};
function profile(root: Root, id: string) {
  const state = root.plugins?.entries?.["arcforgelabs-connector"]?.config;
  const cursor = state?.profileCursor;
  const entries = root.agents?.entries;
  if (
    !state ||
    typeof cursor !== "string" ||
    !/^[a-f0-9]{64}$/.test(cursor) ||
    !entries ||
    !Object.hasOwn(entries, id) ||
    Object.keys(entries).filter((k) => normalizeAgentId(k) === id).length !== 1
  )
    return null;
  const entry = entries[id];
  if (!entry || typeof entry !== "object") return null;
  return { state, entry, revision: revision(id, cursor, entry) };
}
function revision(id: string, cursor: string, entry: Entry) {
  return createHash("sha256")
    .update(JSON.stringify([id, cursor, entry.name, entry.identity?.name, entry.identity?.avatar]))
    .digest("hex");
}
function denied(): never {
  throw Error("connector publication unavailable");
}

// Only for hosts verified to guard single-root atomic writes and exclude
// concurrent writers. The cursor and exact name change in the same file.
// No sidecar acknowledgement can independently authorize another write.
export function guardedProfiles(
  config: Config,
  session: RuntimeSession,
  dispatch: (id: string) => Dispatch | null,
): Atomic {
  // A handler may still see the pre-reload runtime snapshot after a write.
  // Verify the committed file independently before signing the receipt.
  let committed: { path: string; hash: string } | undefined;
  return {
    async read(id) {
      const observedAt = Date.now();

      const { readConfigFileSnapshotForWrite } = await import("openclaw/plugin-sdk/config-mutation");
      const { snapshot } = await readConfigFileSnapshotForWrite();
      if (
        !snapshot.valid ||
        !snapshot.exists ||
        (committed && (snapshot.path !== committed.path || snapshot.hash !== committed.hash)) ||
        snapshot.includedPaths?.length ||
        snapshot.agentRosterIncludeOwned
      )
        return null;
      const p = profile(snapshot.config as Root, id);
      return p ? { observedAt, revision: p.revision, entries: { [id]: p.entry } } : null;
    },
    async commit(operationId, apply) {
      const decision = dispatch(operationId);
      if (!decision || !decision.writable || decision.approved.operationId !== operationId) return null;
      const approved = structuredClone(decision.approved);
      const publicKey = createPublicKey(session.signingKey).export({ format: "jwk" }).x;
      const id = approved.target.upstreamAgentId;
      const cursor = randomBytes(32).toString("hex");
      let nextRevision = "";
      let prepared = false,
        checked = false;
      function guard() {
        const live = dispatch(operationId);
        if (
          !live ||
          live.writable !== true ||
          live.healthRevision !== approved.healthRevision ||
          JSON.stringify(live.approved) !== JSON.stringify(approved)
        )
          denied();
        live.assertCurrent();
        const a = session.current(),
          t = approved.target;
        if (
          !a ||
          !publicKey ||
          a.enrolledKey !== publicKey ||
          session.signal.aborted ||
          a.online !== true ||
          a.actorId !== approved.actorId ||
          a.accountId !== approved.accountId ||
          a.computerId !== t.computerId ||
          a.gatewayId !== t.gatewayId ||
          a.generation !== t.generation ||
          a.grantRevision !== approved.grantRevision ||
          !Number.isSafeInteger(a.expiresAt) ||
          a.expiresAt < approved.expiresAt ||
          Date.now() >= approved.expiresAt ||
          !["discover", "agent.open", "agent.edit"].every((c) => a.capabilities.includes(c)) ||
          !a.verified.includes(approved.action) ||
          !a.verified.includes("profile.read") ||
          !a.verified.includes("agents.list")
        )
          denied();
        const claims = a.agents.filter((x) => x.agentId === t.agentId || x.upstreamAgentId === id);
        if (claims.length !== 1 || claims[0].agentId !== t.agentId || claims[0].upstreamAgentId !== id)
          denied();
        if (prepared) checked = true;
      }
      guard();
      const result = await config.mutateConfigFile({
        afterWrite: { mode: "auto" },
        writeOptions: { assertCurrent: guard },
        mutate(draft, { snapshot, previousHash }) {
          guard();
          if (
            prepared ||
            !previousHash ||
            !snapshot.valid ||
            !snapshot.exists ||
            snapshot.includedPaths?.length ||
            snapshot.agentRosterIncludeOwned
          )
            denied();
          const p = profile(draft as Root, id),
            authority = session.current();
          if (!p || !authority || p.revision !== approved.expectedRevision) denied();
          const picture = approved.action === "agent.picture";
          nextRevision = revision(
            id,
            cursor,
            picture
              ? { ...p.entry, identity: { ...p.entry.identity, avatar: approved.avatar } }
              : { name: approved.name, identity: { ...p.entry.identity, name: approved.name } },
          );
          const deadline = apply({
            authority,
            approved,
            healthRevision: decision.healthRevision,
            writable: decision.writable,
            profile: { revision: p.revision, entries: { [id]: p.entry } },
            nextRevision,
          });
          if (
            deadline !== approved.expiresAt ||
            (picture
              ? pictureHash(p.entry.identity?.avatar) !== approved.picture
              : p.entry.name !== approved.name || p.entry.identity?.name !== approved.name)
          )
            denied();
          p.state.profileCursor = cursor;
          prepared = true;
        },
      });
      if (!prepared || !checked || !result.persistedHash || result.persistedHash === result.previousHash)
        return null;
      committed = { path: result.path, hash: result.persistedHash };
      return { revision: nextRevision, completedAt: Date.now() };
    },
  };
}
