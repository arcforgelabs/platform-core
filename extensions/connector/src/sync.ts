// The settings line, contract version 1 (ui/worker/connector/contract.ts in
// the platform repo). Once a minute the connector reads the console's wanted
// settings for this box, applies them through stock OpenClaw config, and
// reports what the box really has.
//
// Only these five fields exist. A console change can reach nothing else on
// the box: no shell, no files, no keys.
//
// Owner rule (the user config rule: users own their config):
//   user      the last change wins. When a user changes the field in the box
//             after the connector set it, the connector keeps the user's
//             value and reports it as "kept"; the console then takes it as
//             its own wish, so it never sets it back.
//   platform  the console's value always wins; the connector puts it back.
import { describePicture, mascotAvatar, type Picture } from "./picture.js";

export const CONTRACT_VERSION = 1;

export type FieldName = "agent.picture" | "agent.name" | "update.channel" | "update.auto" | "telemetry.metrics";
export type Wanted = {
  contract: number;
  version: number;
  fields: Partial<Record<FieldName, unknown>>;
  name_revision?: { version: number; source: "console" | "gateway" };
};
export type Result = "applied" | "kept" | "failed";

const OWNER: Record<FieldName, "user" | "platform"> = {
  "agent.picture": "user",
  "agent.name": "user",
  "update.channel": "platform",
  "update.auto": "user",
  "telemetry.metrics": "platform",
};
export const FIELD_NAMES = Object.keys(OWNER) as FieldName[];

/** What the connector keeps between runs (a small JSON file in its state folder). */
export type SyncState = {
  /** The last wanted state it read: used while the console has nothing newer. */
  wanted?: Wanted;
  /** Each field's value right after the connector last set or saw it in step. */
  last: Partial<Record<FieldName, unknown>>;
  /** A requested name stays authoritative until the active config confirms it. */
  pendingName?: string;
  /** The local name last offered to the console, so its echo is not a new edit. */
  keptName?: string;
  /** The avatar value it wrote for a mascot, so it reads back as that mascot. */
  avatar?: { avatar: string; mascot: string };
};

type Identity = { name?: string; avatar?: string; emoji?: string; theme?: string };
export type BoxConfig = {
  agents?: { entries?: Record<string, { name?: string; identity?: Identity } & Record<string, unknown>> } & Record<string, unknown>;
  update?: { channel?: string; auto?: { enabled?: boolean } & Record<string, unknown> } & Record<string, unknown>;
  diagnostics?: { otel?: { metrics?: boolean } & Record<string, unknown> } & Record<string, unknown>;
} & Record<string, unknown>;

const NAME = /^[^\p{Cc}\p{Zl}\p{Zp}]{1,64}$/u;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The box's value for each field, in contract terms. A value the contract
 * cannot carry (for example the extended-stable channel, or a long name) is
 * left out, so the report is never refused as a whole.
 */
export function readFields(cfg: BoxConfig, agentId: string | undefined, state: SyncState): Partial<Record<FieldName, unknown>> {
  const out: Partial<Record<FieldName, unknown>> = {};
  const entry = agentId ? cfg.agents?.entries?.[agentId] : undefined;
  const identity = entry?.identity;
  if (agentId) {
    const picture = describePicture(identity, state.avatar);
    if (picture) out["agent.picture"] = picture;
    const name = identity?.name ?? entry?.name;
    if (typeof name === "string" && name.trim() === name && NAME.test(name)) out["agent.name"] = name;
  }
  const channel = cfg.update?.channel;
  if (channel === "stable" || channel === "beta" || channel === "dev") out["update.channel"] = channel;
  const auto = cfg.update?.auto?.enabled;
  if (typeof auto === "boolean") out["update.auto"] = auto;
  const metrics = cfg.diagnostics?.otel?.metrics;
  if (typeof metrics === "boolean") out["telemetry.metrics"] = metrics;
  return out;
}

/** Put one wanted value into a config draft. Returns false when it cannot. */
function write(draft: BoxConfig, agentId: string | undefined, name: FieldName, value: unknown, state: SyncState): boolean {
  if (name === "agent.picture" || name === "agent.name") {
    const entry = agentId ? draft.agents?.entries?.[agentId] : undefined;
    if (!entry) return false;
    entry.identity ??= {};
    if (name === "agent.name") {
      entry.name = value as string;
      entry.identity.name = value as string;
      return true;
    }
    const picture = value as Picture;
    // A custom picture needs the console's picture upload, a later step.
    if (picture.source !== "mascot") return false;
    const avatar = mascotAvatar(picture.mascot);
    entry.identity.avatar = avatar;
    state.avatar = { avatar, mascot: picture.mascot };
    return true;
  }
  if (name === "update.channel" || name === "update.auto") {
    draft.update ??= {};
    if (name === "update.channel") draft.update.channel = value as string;
    else (draft.update.auto ??= {}).enabled = value as boolean;
    return true;
  }
  draft.diagnostics ??= {};
  (draft.diagnostics.otel ??= {}).metrics = value as boolean;
  return true;
}

export type Plan = {
  /** The fields to write, or none when the box already matches. */
  writes: [FieldName, unknown][];
  results: Partial<Record<FieldName, Result>>;
};

export function receiveWanted(state: SyncState, wanted: Wanted): void {
  const previous = state.wanted?.fields["agent.name"];
  const next = wanted.fields["agent.name"];
  if (previous !== next || state.wanted?.name_revision?.version !== wanted.name_revision?.version) {
    const localEcho = wanted.name_revision
      ? wanted.name_revision.source === "gateway"
      : next === state.keptName;
    if (typeof next === "string" && localEcho) {
      state.last["agent.name"] = next;
      delete state.pendingName;
    } else if (typeof next === "string") {
      state.pendingName = next;
    } else {
      delete state.pendingName;
    }
    delete state.keptName;
  }
  state.wanted = wanted;
}

export function hasActiveName(cfg: BoxConfig, agentId: string | undefined, expected: unknown): boolean {
  const entry = agentId ? cfg.agents?.entries?.[agentId] : undefined;
  return typeof expected === "string" && entry?.name === expected && entry?.identity?.name === expected;
}

/**
 * Decide, for each wanted field, whether to write it, keep the user's own
 * value, or leave it because it already matches.
 */
export function plan(cfg: BoxConfig, agentId: string | undefined, state: SyncState): Plan {
  const writes: [FieldName, unknown][] = [];
  const results: Partial<Record<FieldName, Result>> = {};
  const have = readFields(cfg, agentId, state);
  for (const [name, value] of Object.entries(state.wanted?.fields ?? {}) as [FieldName, unknown][]) {
    if (!(name in OWNER)) continue;
    const pendingRename = name === "agent.name" && state.pendingName === value;
    if (pendingRename ? hasActiveName(cfg, agentId, value) : same(have[name], value)) {
      results[name] = "applied";
      continue;
    }
    const userChanged = OWNER[name] === "user" && name in state.last && !same(have[name], state.last[name]);
    if (userChanged && !pendingRename) {
      results[name] = "kept";
      continue;
    }
    writes.push([name, value]);
  }
  return { writes, results };
}

/** Apply the planned writes to a config draft; the failed ones are marked. */
export function applyWrites(draft: BoxConfig, agentId: string | undefined, p: Plan, state: SyncState): void {
  for (const [name, value] of p.writes) p.results[name] = write(draft, agentId, name, value, state) ? "applied" : "failed";
}

/** Keep the last value shared with the console. A local edit stays distinct
 * while the console still wants an older value. */
export function remember(state: SyncState, have: Partial<Record<FieldName, unknown>>, results: Partial<Record<FieldName, Result>>): void {
  for (const name of FIELD_NAMES) {
    if (results[name] === "applied") state.last[name] = have[name];
    else if (state.wanted && !(name in state.wanted.fields)) delete state.last[name];
  }
  if (results["agent.name"] === "applied") {
    delete state.pendingName;
    delete state.keptName;
  } else if (results["agent.name"] === "kept") {
    const name = have["agent.name"];
    state.keptName = typeof name === "string" ? name : undefined;
  }
}
