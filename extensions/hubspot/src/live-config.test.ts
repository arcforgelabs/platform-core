import { afterEach, describe, expect, it, vi } from "vitest";
import entry from "./index.js";

afterEach(() => vi.unstubAllGlobals());

describe("hubspot tools read the live config", () => {
  it("uses the token resolved after start, not the register-time SecretRef", async () => {
    const tools: any[] = [];
    const ref = { source: "store", provider: "default", id: "HUBSPOT_TOKEN" };
    let current: any = { plugins: { entries: { "arcforgelabs-hubspot": { config: { accessToken: ref } } } } };
    const api: any = {
      pluginConfig: { accessToken: ref },
      runtime: { config: { current: () => current } },
      logger: { info() {}, warn() {} },
      registerTool: (tool: any) => tools.push(tool),
      registerHttpRoute: () => {},
    };
    entry.register(api);
    const status = tools.find((t) => t.name === "hs_status");
    await expect(status.execute("c1", {})).rejects.toThrow(/unresolved SecretRef/);
    // The store secret is added while the Gateway runs; the runtime snapshot refreshes.
    current = { plugins: { entries: { "arcforgelabs-hubspot": { config: { accessToken: "pat-live" } } } } };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ portalId: 1 }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await status.execute("c2", {});
    const headers = (fetchMock.mock.calls[0] as any)[1].headers;
    expect(headers.Authorization).toBe("Bearer pat-live");
  });
});
