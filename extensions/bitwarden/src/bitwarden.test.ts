import { describe, expect, it } from "vitest";
import { getToolPluginMetadata } from "openclaw/plugin-sdk/tool-plugin";
import entry from "./index.js";
import { loopbackCdp, resolveConfig } from "./config.js";
import { agentAccessSource, hostMatches, memberSource, parseAacOutput, pickBwItem, SourceError, type Login } from "./source.js";
import { fillLogin } from "./fill.js";
import type { PageDriver } from "./page.js";

const USER = "user-value-7f3a";
const PASS = "pass-value-9c1e";
const login: Login = { username: USER, password: PASS, uris: ["https://example.com/login"] };

function fakeTab(href: string, opts: { plan?: { username: boolean; password: true } | null; originNow?: string } = {}) {
  const typed: Array<[string, string]> = []; let closed = false;
  const tab: PageDriver = {
    href: async () => href,
    plan: async () => (opts.plan === undefined ? { username: true, password: true } : opts.plan),
    type: async (field, text, origin) => { if ((opts.originNow ?? new URL(href).origin) !== origin) return false; typed.push([field, text]); return true; },
    close: async () => { closed = true; },
  };
  return { tab, typed, closed: () => closed };
}
const run = (href: string, source: (h: string) => Promise<Login>, site = "example.com", tabOpts = {}) => {
  const t = fakeTab(href, tabOpts); let asked = 0;
  const p = fillLogin({ site }, { cdpUrl: "http://127.0.0.1:18800", source: async (h) => { asked++; return source(h); }, openTab: async () => t.tab });
  return p.then((r) => ({ r, t, asked }));
};
const noValues = (r: unknown) => { const s = JSON.stringify(r); expect(s).not.toContain(USER); expect(s).not.toContain(PASS); };

describe("plugin surface", () => {
  it("declares one tool", () => {
    const meta = getToolPluginMetadata(entry);
    expect(meta?.id).toBe("arcforgelabs-bitwarden-autofill");
    expect(meta?.tools.map((x) => x.name)).toEqual(["bitwarden_autofill"]);
  });
});

describe("fillLogin", () => {
  it("types both fields into the page and returns no value", async () => {
    const { r, t } = await run("https://app.example.com/sign-in", async () => login);
    expect(r).toEqual({ status: "filled", site: "app.example.com", fields: ["username", "password"] });
    expect(t.typed).toEqual([["username", USER], ["password", PASS]]);
    expect(t.closed()).toBe(true);
    noValues(r);
  });
  it("refuses a page that is not HTTPS, before it asks Bitwarden", async () => {
    const { r, asked } = await run("http://example.com/login", async () => login);
    expect(r).toMatchObject({ status: "refused", reason: "not_https" }); expect(asked).toBe(0);
  });
  it("refuses a tab on another site, before it asks Bitwarden", async () => {
    const { r, asked } = await run("https://example.com.evil.test/login", async () => login);
    expect(r).toMatchObject({ status: "refused", reason: "site_mismatch" }); expect(asked).toBe(0);
  });
  it("refuses a page with no password field, before it asks Bitwarden", async () => {
    const { r, asked } = await run("https://example.com/login", async () => login, "example.com", { plan: null });
    expect(r).toMatchObject({ status: "refused", reason: "no_field" }); expect(asked).toBe(0);
  });
  it("refuses a login that is saved for another site", async () => {
    const { r, t } = await run("https://example.com/login", async () => ({ ...login, uris: ["https://other.test"] }));
    expect(r).toMatchObject({ status: "refused", reason: "uri_mismatch" }); expect(t.typed).toEqual([]); noValues(r);
  });
  it("types nothing when the page moved to another origin", async () => {
    const { r, t } = await run("https://example.com/login", async () => login, "example.com", { originNow: "https://evil.test" });
    expect(r).toMatchObject({ status: "refused", reason: "page_changed" }); expect(t.typed).toEqual([]); noValues(r);
  });
  it("hides the text of an unknown error", async () => {
    const { r } = await run("https://example.com/login", async () => { throw new Error(`boom ${PASS}`); });
    expect(r).toEqual({ status: "refused", reason: "failed", message: "The fill failed." });
  });
  it("passes a source refusal through", async () => {
    const { r } = await run("https://example.com/login", async () => { throw new SourceError("denied", "The owner denied the request."); });
    expect(r).toMatchObject({ status: "refused", reason: "denied" });
  });
});

describe("hostMatches", () => {
  it("accepts the host and its subdomains only", () => {
    expect(hostMatches("example.com", "https://example.com/a")).toBe(true);
    expect(hostMatches("login.example.com", "example.com")).toBe(true);
    expect(hostMatches("badexample.com", "example.com")).toBe(false);
    expect(hostMatches("example.com.evil.test", "example.com")).toBe(false);
    expect(hostMatches("example.com", "not a url")).toBe(false);
  });
});

describe("Agent Access source", () => {
  const out = JSON.stringify({ success: true, credential: { username: USER, password: PASS, uri: "https://example.com", domain: "example.com" } });
  it("reads the last JSON line", () => {
    expect(parseAacOutput(`waiting\n${out}\n`)).toEqual({ username: USER, password: PASS, totp: undefined, uris: ["https://example.com", "example.com"] });
  });
  it("runs aac connect for the page host with a small environment", async () => {
    let seen: any;
    const src = agentAccessSource({ mode: "agent-access", cdpUrl: "", command: "aac" }, async (cmd, args, env) => { seen = { cmd, args, env }; return { code: 0, stdout: out }; });
    await src("example.com");
    expect(seen.args).toEqual(["connect", "--domain", "example.com", "--output", "json", "--timeout", "120"]);
    expect(Object.keys(seen.env).sort()).toEqual(["HOME", "LANG", "PATH"].concat(process.env.AAC_TOKEN ? ["AAC_TOKEN"] : []).sort());
  });
  it("maps exit code 4 to a denial", async () => {
    const src = agentAccessSource({ mode: "agent-access", cdpUrl: "", command: "aac" }, async () => ({ code: 4, stdout: "" }));
    await expect(src("example.com")).rejects.toMatchObject({ code: "denied" });
  });
  it("refuses an answer with no password", () => {
    expect(() => parseAacOutput(JSON.stringify({ success: true, credential: { username: USER } }))).toThrow(SourceError);
  });
});

describe("member source", () => {
  const item = (uri: string) => ({ type: 1, login: { username: USER, password: PASS, uris: [{ uri }] } });
  it("picks the one matching login", () => {
    expect(pickBwItem([item("https://example.com"), item("https://other.test")], "example.com").password).toBe(PASS);
  });
  it("refuses two matching logins", () => {
    expect(() => pickBwItem([item("https://example.com"), item("https://login.example.com")], "login.example.com")).toThrow(/More than one/);
  });
  it("unlocks once, then lists items with the session", async () => {
    const calls: string[][] = [];
    const src = memberSource({ mode: "member", cdpUrl: "", command: "bw", clientId: "id", clientSecret: "sec", masterPassword: "mp" }, async (_c, args, env) => {
      calls.push(args);
      if (args[0] === "status") return { code: 0, stdout: '{"status":"locked"}' };
      if (args[0] === "unlock") { expect(env.BW_PASSWORD).toBe("mp"); return { code: 0, stdout: "session-key\n" }; }
      if (args[0] === "list") { expect(env.BW_SESSION).toBe("session-key"); expect(env.BW_PASSWORD).toBeUndefined(); return { code: 0, stdout: JSON.stringify([item("https://example.com")]) }; }
      return { code: 0, stdout: "" };
    });
    await src("example.com"); await src("example.com");
    expect(calls.filter((a) => a[0] === "unlock")).toHaveLength(1);
  });
});

describe("config", () => {
  it("accepts loopback DevTools only", () => {
    expect(loopbackCdp()).toBe("http://127.0.0.1:18800");
    expect(() => loopbackCdp("http://10.0.0.5:18800")).toThrow(/loopback/);
    expect(() => loopbackCdp("https://127.0.0.1:18800")).toThrow(/http/);
  });
  it("needs resolved member secrets", () => {
    expect(() => resolveConfig({ mode: "member", member: { clientId: { source: "store", provider: "default", id: "X" } } })).toThrow(/not resolved/);
    expect(resolveConfig({}).mode).toBe("agent-access");
  });
});

import { approvalFor, approvalMode, siteKey } from "./approval.js";
describe("approval card", () => {
  it("asks by default in member mode and not in agent-access mode", () => {
    expect(approvalMode({ mode: "member" })).toBe("ask");
    expect(approvalMode({})).toBe("off");
    expect(approvalMode({ approval: "ask" })).toBe("ask");
  });
  it("names the site and holds no value", () => {
    const r = approvalFor({ mode: "member" }, { site: "https://Login.Example.com/x" }, new Set());
    expect(r?.requireApproval.title).toBe("Sign in to login.example.com with Bitwarden");
    expect(r?.requireApproval.allowedDecisions).toEqual(["allow-once", "allow-always", "deny"]);
  });
  it("remembers allow always for that site only", () => {
    const mem = new Set<string>();
    approvalFor({ mode: "member" }, { site: "example.com" }, mem)!.requireApproval.onResolution("allow-always");
    expect(approvalFor({ mode: "member" }, { site: "example.com" }, mem)).toBeUndefined();
    expect(approvalFor({ mode: "member" }, { site: "other.test" }, mem)).toBeDefined();
    approvalFor({ mode: "member" }, { site: "other.test" }, mem)!.requireApproval.onResolution("allow-once");
    expect(mem.has("other.test")).toBe(false);
  });
  it("reads a bare host", () => { expect(siteKey(" Example.com ")).toBe("example.com"); expect(siteKey("")).toBe(""); });
});
