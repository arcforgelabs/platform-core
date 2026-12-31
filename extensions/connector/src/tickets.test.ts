import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import connector, { supportTicket } from "./index.js";

const SELF = "bqrsa1";
const OTHER = "bqrsb2";
const tickets = [
  { id: "sa00000000", box: SELF, originBox: SELF, title: "Mine", state: "open" },
  { id: "sb00000000", box: OTHER, originBox: null, title: "For Ops", state: "open" },
];

// A fake console: answers the list with the console's access, and records each call.
function fakeConsole(access: object, acceptsSessionOrigin?: boolean) {
  const calls: { method: string; url: string; body?: unknown; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (url: URL, init: RequestInit) => {
    calls.push({ method: init.method!, url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined, headers: init.headers as Record<string, string> });
    if (init.method === "GET" && new URL(url).pathname === "/api/connector/tickets") return Response.json({ tickets, access, box: SELF, acceptsSessionOrigin });
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const consoleAccess = { own: "write", for: "none", boxes: { [OTHER]: { opened: "none", for: "write" } }, anyBox: "none", account: "none" };
const cfg = (limit?: object) => ({ accessClientId: "id.access", accessClientSecret: "s3cret", tickets: { enabled: true, limit } });

describe("support ticket tool", () => {
  it("is off until a box user turns it on, and needs the console token", async () => {
    await expect(supportTicket({}, { action: "list" })).rejects.toThrow(/off for this box/);
    await expect(supportTicket({ tickets: { enabled: true } }, { action: "list" })).rejects.toThrow(/no console token/);
  });

  it("lists, opens and answers through the console with the Access token", async () => {
    const c = fakeConsole(consoleAccess);
    const list = (await supportTicket(cfg(), { action: "list" }, undefined, c.fetchImpl)) as { tickets: unknown[] };
    expect(list.tickets).toHaveLength(2);
    await supportTicket(cfg(), { action: "open", title: "Link down", body: "WhatsApp stopped" }, undefined, c.fetchImpl);
    await supportTicket(cfg(), { action: "reply", id: "sb00000000", body: "Still down" }, undefined, c.fetchImpl);
    const writes = c.calls.filter((x) => x.method !== "GET");
    expect(writes.map((x) => [x.method, new URL(x.url).pathname, x.body])).toEqual([
      ["POST", "/api/connector/tickets", { title: "Link down", body: "WhatsApp stopped", box: SELF }],
      ["POST", "/api/connector/tickets/sb00000000/messages", { body: "Still down" }],
    ]);
    expect(c.calls[0].url.startsWith("https://platform.arcforge.au/")).toBe(true);
    expect(c.calls[0].headers["CF-Access-Client-Id"]).toBe("id.access");
  });

  it("lets the box narrow the console's access, never widen it", async () => {
    const c = fakeConsole(consoleAccess);
    // The box limit allows only its own tickets: the ticket for Ops is gone.
    const narrowed = (await supportTicket(cfg({ own: "write" }), { action: "list" }, undefined, c.fetchImpl)) as { tickets: { id: string }[] };
    expect(narrowed.tickets.map((t) => t.id)).toEqual(["sa00000000"]);
    await expect(supportTicket(cfg({ own: "write" }), { action: "reply", id: "sb00000000", body: "x" }, undefined, c.fetchImpl)).rejects.toThrow(/No such ticket/);
    // Read only on its own: no reply.
    await expect(supportTicket(cfg({ own: "read" }), { action: "close", id: "sa00000000" }, undefined, c.fetchImpl)).rejects.toThrow(/only read/);
    // A wide local limit does not add what the console does not give.
    const wide = fakeConsole({ ...consoleAccess, boxes: {} });
    await expect(supportTicket(cfg({ account: "write" }), { action: "get", id: "sb00000000" }, undefined, wide.fetchImpl)).rejects.toThrow(/No such ticket/);
    expect(c.calls.every((x) => x.method === "GET")).toBe(true);
  });

  it("sends runtime transcript metadata only to consoles that advertise support", async () => {
    const origin = { key: "agent:reef:main", id: "13b581e7-ba46-4400-8b4a-dcf7fea7c000", revision: "13b581e7-ba46-4400-8b4a-dcf7fea7c001" };
    const action = { action: "reply" as const, id: "sb00000000", body: "Still down" };
    const current = fakeConsole(consoleAccess, true);
    const previous = fakeConsole(consoleAccess);
    await supportTicket(cfg(), action, undefined, current.fetchImpl, origin);
    await supportTicket(cfg(), action, undefined, previous.fetchImpl, origin);
    expect(current.calls[1]?.body).toEqual({ body: "Still down", originSession: origin });
    expect(previous.calls[1]?.body).toEqual({ body: "Still down" });
  });

  it("uses the current tool factory session even if tool input claims a different one", async () => {
    const console = fakeConsole(consoleAccess, true);
    const runtimeSession = {
      sessionKey: "agent:reef:main",
      sessionId: "13b581e7-ba46-4400-8b4a-dcf7fea7c000",
      assertInvocationCurrent: vi.fn(),
    };
    const revision = "13b581e7-ba46-4400-8b4a-dcf7fea7c001";
    vi.doMock("openclaw/plugin-sdk/session-store-runtime", () => ({
      resolveStorePath: () => "fixture-store",
      getSessionEntryAsync: async () => ({ sessionId: runtimeSession.sessionId, lifecycleRevision: revision }),
    }));
    const registerTool = vi.fn();
    const api = {
      pluginConfig: cfg(),
      runtime: { config: { current: () => ({}) } },
      registerService: vi.fn(),
      registerTool,
    } as unknown as OpenClawPluginApi;
    vi.stubGlobal("fetch", console.fetchImpl);
    try {
      await connector.register(api);
      const tool = registerTool.mock.calls[0]![0](runtimeSession);
      await tool.execute("fixture-call", {
        action: "open",
        title: "Agent needs support",
        body: "Please check the channel.",
        originSession: { key: "agent:other:main", id: "wrong" },
      });
      expect(console.calls[1]?.body).toMatchObject({
        originSession: { key: runtimeSession.sessionKey, id: runtimeSession.sessionId, revision },
      });
      expect(runtimeSession.assertInvocationCurrent).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
      vi.doUnmock("openclaw/plugin-sdk/session-store-runtime");
    }
  });

  it("checks invocation authority again after the capability lookup", async () => {
    const console = fakeConsole(consoleAccess, true);
    const guard = () => {
      if (console.calls.length) throw new Error("Invocation is stale");
    };
    await expect(supportTicket(
      cfg(),
      { action: "reply", id: "sb00000000", body: "Still down" },
      undefined,
      console.fetchImpl,
      undefined,
      guard,
    )).rejects.toThrow("Invocation is stale");
    expect(console.calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("refuses a bad id and a plain http console", async () => {
    const c = fakeConsole(consoleAccess);
    await expect(supportTicket(cfg(), { action: "get", id: "../x" }, undefined, c.fetchImpl)).rejects.toThrow(/ticket id/);
    await expect(supportTicket({ ...cfg(), consoleUrl: "http://evil.example" }, { action: "list" }, undefined, c.fetchImpl)).rejects.toThrow(/https/);
  });
});
