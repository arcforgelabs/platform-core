export type SecretRef = { source: string; provider: string; id: string };
export type SecretInput = string | SecretRef | undefined;

export type BitwardenAutofillConfig = {
  /** agent-access: the owner approves each login in Bitwarden Agent Access. member: the claw's own Bitwarden member. */
  mode?: "agent-access" | "member";
  /** ask: an OpenClaw Approve or Deny card before each fill. Default ask in member mode, off in agent-access mode. */
  approval?: "ask" | "off";
  /** Chrome DevTools address of the managed browser profile, loopback only. */
  cdpUrl?: string;
  agentAccess?: { command?: string; relayUrl?: string };
  member?: { command?: string; serverUrl?: string; clientId?: SecretInput; clientSecret?: SecretInput; masterPassword?: SecretInput };
};

export type ResolvedConfig =
  | { mode: "agent-access"; cdpUrl: string; command: string; relayUrl?: string }
  | { mode: "member"; cdpUrl: string; command: string; serverUrl?: string; clientId: string; clientSecret: string; masterPassword: string };

const DEFAULT_CDP = "http://127.0.0.1:18800";

function secret(value: SecretInput, name: string): string {
  if (typeof value !== "string") throw new Error(`${name} is not resolved. Store it as a SecretRef (source store) and let the Gateway resolve it.`);
  const v = value.trim();
  if (!v) throw new Error(`${name} is empty.`);
  return v;
}

/** The managed browser is local. A remote DevTools address would send the password over the network. */
export function loopbackCdp(raw?: string): string {
  const url = new URL((raw ?? DEFAULT_CDP).trim());
  if (url.protocol !== "http:") throw new Error("cdpUrl must be http on loopback.");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("cdpUrl must be a loopback address.");
  return url.origin;
}

export function resolveConfig(config: BitwardenAutofillConfig | undefined): ResolvedConfig {
  const c = config ?? {};
  const cdpUrl = loopbackCdp(c.cdpUrl);
  const mode = c.mode ?? "agent-access";
  if (mode === "agent-access") {
    const relayUrl = c.agentAccess?.relayUrl?.trim() || undefined;
    if (relayUrl && !/^wss:\/\//.test(relayUrl)) throw new Error("agentAccess.relayUrl must start with wss://.");
    return { mode, cdpUrl, command: c.agentAccess?.command?.trim() || "aac", relayUrl };
  }
  if (mode === "member") {
    const m = c.member ?? {};
    const serverUrl = m.serverUrl?.trim() || undefined;
    if (serverUrl && !/^https:\/\//.test(serverUrl)) throw new Error("member.serverUrl must start with https://.");
    return { mode, cdpUrl, command: m.command?.trim() || "bw", serverUrl, clientId: secret(m.clientId, "member.clientId"), clientSecret: secret(m.clientSecret, "member.clientSecret"), masterPassword: secret(m.masterPassword, "member.masterPassword") };
  }
  throw new Error("mode must be agent-access or member.");
}
