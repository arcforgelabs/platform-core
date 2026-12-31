import { execFile } from "node:child_process";
import type { ResolvedConfig } from "./config.js";

/** A login held only in plugin memory. It never goes into a tool result, a log or an error. */
export type Login = { username?: string; password: string; totp?: string; uris: string[] };
export type LoginSource = (host: string, signal?: AbortSignal) => Promise<Login>;

export class SourceError extends Error {
  constructor(readonly code: "not_found" | "denied" | "unavailable" | "no_password", message: string) { super(message); this.name = "SourceError"; }
}

type Exec = (command: string, args: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal) => Promise<{ code: number; stdout: string }>;

/** Run a command with a small, explicit environment. stdout stays in memory; stderr is dropped. */
export const execCommand: Exec = (command, args, env, signal) => new Promise((resolve, reject) => {
  execFile(command, args, { env, signal, timeout: 150_000, maxBuffer: 1 << 20, windowsHide: true }, (error, stdout) => {
    if (error && typeof (error as any).code !== "number") return reject(new SourceError("unavailable", `${command} could not run.`));
    resolve({ code: error ? Number((error as any).code) : 0, stdout: String(stdout) });
  });
});

function baseEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8" };
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v;
  return env;
}

const AAC_CODES: Record<number, [SourceError["code"], string]> = {
  2: ["unavailable", "The Agent Access relay could not be reached."],
  3: ["unavailable", "The Agent Access pairing failed. Pair the claw again on the owner's computer."],
  4: ["denied", "The owner denied the request, or Bitwarden has no login for this site."],
  5: ["unavailable", "The Agent Access fingerprint did not match. Pair the claw again."],
};

/** Parse `aac connect --output json`: {"success":true,"credential":{username,password,totp,uri,domain}}. */
export function parseAacOutput(stdout: string): Login {
  let data: any;
  try { data = JSON.parse(stdout.trim().split("\n").pop() ?? ""); } catch { throw new SourceError("unavailable", "Agent Access returned no readable answer."); }
  if (!data?.success) throw new SourceError("denied", "Agent Access did not give a login.");
  const c = data.credential ?? {};
  if (typeof c.password !== "string" || !c.password) throw new SourceError("no_password", "The Bitwarden item has no password.");
  const uris = [c.uri, c.domain].filter((u): u is string => typeof u === "string" && !!u);
  return { username: typeof c.username === "string" ? c.username : undefined, password: c.password, totp: typeof c.totp === "string" ? c.totp : undefined, uris };
}

/** Agent Access: one login for one domain, after the owner approves it on their computer. */
export function agentAccessSource(cfg: Extract<ResolvedConfig, { mode: "agent-access" }>, exec: Exec = execCommand): LoginSource {
  return async (host, signal) => {
    const args = ["connect", "--domain", host, "--output", "json", "--timeout", "120"];
    if (cfg.relayUrl) args.push("--relay-url", cfg.relayUrl);
    const { code, stdout } = await exec(cfg.command, args, baseEnv({ AAC_TOKEN: process.env.AAC_TOKEN }), signal);
    if (code !== 0) { const [c, m] = AAC_CODES[code] ?? ["unavailable", "Agent Access failed."]; throw new SourceError(c, m); }
    return parseAacOutput(stdout);
  };
}

function hostOf(uri: string): string | undefined {
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(uri) ? uri : `https://${uri}`).hostname.toLowerCase(); } catch { return undefined; }
}

/** True when the page host is the login's host or a subdomain of it. */
export function hostMatches(pageHost: string, uri: string): boolean {
  const h = hostOf(uri); const p = pageHost.toLowerCase();
  return !!h && (p === h || p.endsWith(`.${h}`));
}

/** Pick the one login whose web address matches the page. Two or more matches is a refusal, not a guess. */
export function pickBwItem(items: any[], host: string): Login {
  const logins = (Array.isArray(items) ? items : []).filter((i) => i?.type === 1 && i.login);
  const matches = logins.filter((i) => (i.login.uris ?? []).some((u: any) => typeof u?.uri === "string" && hostMatches(host, u.uri)));
  if (!matches.length) throw new SourceError("not_found", "No login for this site is shared with this claw.");
  if (matches.length > 1) throw new SourceError("not_found", "More than one login for this site is shared with this claw. Keep one.");
  const l = matches[0].login;
  if (typeof l.password !== "string" || !l.password) throw new SourceError("no_password", "The Bitwarden item has no password.");
  return { username: typeof l.username === "string" ? l.username : undefined, password: l.password, uris: (l.uris ?? []).map((u: any) => u?.uri).filter(Boolean) };
}

/** Claw member: the claw's own Bitwarden account, which sees only the collection shared with it. */
export function memberSource(cfg: Extract<ResolvedConfig, { mode: "member" }>, exec: Exec = execCommand): LoginSource {
  let session: string | undefined;
  const env = (extra: Record<string, string | undefined> = {}) => baseEnv({ BW_CLIENTID: cfg.clientId, BW_CLIENTSECRET: cfg.clientSecret, BW_NOINTERACTION: "true", ...extra });
  async function unlock(signal?: AbortSignal) {
    if (cfg.serverUrl) await exec(cfg.command, ["config", "server", cfg.serverUrl], env(), signal);
    const status = await exec(cfg.command, ["status"], env(), signal);
    if (/"status"\s*:\s*"unauthenticated"/.test(status.stdout)) {
      const login = await exec(cfg.command, ["login", "--apikey"], env(), signal);
      if (login.code !== 0) throw new SourceError("unavailable", "The claw's Bitwarden sign-in failed.");
    }
    const out = await exec(cfg.command, ["unlock", "--passwordenv", "BW_PASSWORD", "--raw"], env({ BW_PASSWORD: cfg.masterPassword }), signal);
    if (out.code !== 0 || !out.stdout.trim()) throw new SourceError("unavailable", "The claw's Bitwarden vault did not unlock.");
    session = out.stdout.trim();
  }
  return async (host, signal) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!session) await unlock(signal);
      await exec(cfg.command, ["sync"], env({ BW_SESSION: session }), signal);
      const out = await exec(cfg.command, ["list", "items", "--url", host], env({ BW_SESSION: session }), signal);
      if (out.code === 0) { let items: unknown; try { items = JSON.parse(out.stdout); } catch { throw new SourceError("unavailable", "Bitwarden returned no readable list."); } return pickBwItem(items as any[], host); }
      session = undefined;
    }
    throw new SourceError("unavailable", "Bitwarden did not answer.");
  };
}

export function createSource(cfg: ResolvedConfig, exec?: Exec): LoginSource {
  return cfg.mode === "agent-access" ? agentAccessSource(cfg, exec) : memberSource(cfg, exec);
}
