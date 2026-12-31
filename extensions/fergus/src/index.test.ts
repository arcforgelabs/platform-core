import {describe, expect, it, vi} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import entry from "./index.js";


const expectedTools = [
  "fergus_status",
  "fergus_jobs",
  "fergus_quotes",
  "fergus_calendar",
  "fergus_customers",
  "fergus_sites",
  "fergus_contacts",
  "fergus_users",
  "fergus_notes",
  "fergus_tasks",
  "fergus_files",
  "fergus_enquiries",
  "fergus_invoices",
  "fergus_time",
  "fergus_stock",
  "fergus_pricebooks",
  "fergus_favourites",
];

type StatusTool = {name: string; execute: (id: string, params: object) => Promise<unknown>};
type Config = Record<string, unknown>;

function registeredTools(pluginConfig: Config, current?: () => Config) {
  const tools = new Map<string, StatusTool>();
  entry.register({
    pluginConfig,
    runtime: current ? {config: {current}} : undefined,
    registerTool: (tool: StatusTool) => tools.set(tool.name, tool),
  } as unknown as Parameters<typeof entry.register>[0]);
  return tools;
}

describe("fergus plugin", () => {
  it("points package metadata at the canonical source", () => {
    const metadata = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8"),
    );
    expect(metadata.repository).toEqual({
      type: "git",
      url: "https://github.com/arcforgelabs/platform-core.git",
      directory: "extensions/fergus",
    });
  });

  it("declares the full official-API tool surface", () => {
    expect(entry.id).toBe("arcforgelabs-fergus");
    expect([...registeredTools({}).keys()]).toEqual(expectedTools);
  });

  it("allows installation before authentication and separates the optional settings", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../openclaw.plugin.json"), "utf8"),
    );
    expect(manifest.configSchema).not.toHaveProperty("required");
    expect(entry.configSchema?.jsonSchema).toEqual(manifest.configSchema);
    expect(manifest.configGroups.map(({properties}: {properties: string[]}) => properties)).toEqual([
      ["apiToken"],
      ["companyId", "maxRequestsPerMinute", "timezone"],
    ]);
    expect(manifest.uiHints.apiToken.sensitive).toBe(true);
    for (const field of ["companyId", "maxRequestsPerMinute", "timezone"]) {
      expect(manifest.uiHints[field].advanced).toBe(true);
    }
  });

  it.each([
    [{}, "Fergus is not connected"],
    [{apiToken: {source: "store", provider: "default", id: "SYNTHETIC"}}, "did not resolve"],
  ])("does not make a request without a resolved PAT", async (pluginConfig, expected) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    try {
      const status = registeredTools(pluginConfig).get("fergus_status")!;
      await expect(status.execute("test", {})).rejects.toThrow(expected);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the live token after setup and rotation, and stops when it is removed", async () => {
    const ref = {source: "store", provider: "default", id: "SYNTHETIC"};
    let current: Config = {};
    const live = (apiToken: unknown) => ({
      plugins: {entries: {[entry.id]: {config: {apiToken}}}},
    });
    const status = registeredTools({apiToken: "old-startup-token"}, () => current).get("fergus_status")!;
    const fetch = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({guid: "example"}));
    vi.stubGlobal("fetch", fetch);
    try {
      current = live(ref);
      await expect(status.execute("unresolved", {})).rejects.toThrow("did not resolve");
      expect(fetch).not.toHaveBeenCalled();
      for (const token of ["first-token", "rotated-token"]) {
        current = live(token);
        const result = await status.execute(token, {});
        expect(result).toMatchObject({details: {data: {connected: true}}});
        expect(fetch).toHaveBeenCalledTimes(3);
        for (const [, init] of fetch.mock.calls) {
          expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${token}`);
        }
        fetch.mockClear();
      }
      current = {};
      await expect(status.execute("removed", {})).rejects.toThrow("Fergus is not connected");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("accepts protected store SecretRefs", () => {
    const manifest = readFileSync(resolve(import.meta.dirname, "../openclaw.plugin.json"), "utf8");
    expect(JSON.parse(manifest).contracts.tools).toEqual(expectedTools);
    expect(manifest).toContain('"const": "store"');
    expect(manifest).toContain('"path": "apiToken"');
    expect(manifest).not.toContain('"filePath"');
    expect(manifest).not.toContain("privateIntegrationToken");
    expect(manifest).not.toContain("locationId");
  });

  it("exposes every tool through intended profiles with explicit safety metadata", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../openclaw.plugin.json"), "utf8"),
    );
    expect(Object.keys(manifest.toolMetadata)).toEqual(expectedTools);
    for (const name of expectedTools) {
      expect(manifest.toolMetadata[name].profiles).toEqual(["coding", "full"]);
      expect(manifest.toolMetadata[name].replaySafe).toBe(name === "fergus_status");
      expect(manifest.toolMetadata[name].sideEffecting).toBe(name !== "fergus_status");
    }
  });

  it("declares an OpenClaw floor without an upper bound", () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8"));
    expect(pkg.peerDependencies.openclaw).toBe(">=2026.9.3");
    expect(pkg.openclaw.compat.pluginApi).toBe(">=2026.9.3");
    expect(pkg.openclaw.compat.minGatewayVersion).toBe("2026.9.3");
    expect(pkg.peerDependencies.openclaw).not.toMatch("<=");
    expect(pkg.openclaw.compat.pluginApi).not.toMatch("<=");
    expect(pkg.files).toEqual([
      "lib",
      "openclaw.plugin.json",
      "README.md",
      "skills",
      "assets/icon.png",
      "LICENSE",
      "PROVENANCE.json",
    ]);
  });
});
