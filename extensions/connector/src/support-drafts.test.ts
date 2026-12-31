import { afterEach, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import connector from "./index.js";
import { pollDraft } from "./support-drafts.js";
import { createConsoleClient } from "./tickets.js";

const plugin = "arcforgelabs-connector";
const job = { agent: "babc12", job: "lease", revision: "v1", question: "Show my files", guide: "Published help" };

function fixture(item: unknown = job) {
  const config = {
    accessClientId: "test-client", accessClientSecret: "test-credential",
    supportDrafts: { enabled: true, agent: "babc12", agentId: "helper" },
  };
  const entries = { [plugin]: { enabled: true, config } };
  const current = () => ({ plugins: { entries }, agents: { entries: { helper: {}, main: {} } } });
  const complete = vi.fn(async () => ({ text: " Draft for review " }));
  const run = vi.fn();
  const runtime = { config: { current }, subagent: { complete, run } };
  const registerService = vi.fn();
  const api = { runtime, registerService, registerTool: vi.fn() } as unknown as OpenClawPluginApi;
  const http = vi.fn(async (url: URL, _options: RequestInit) =>
    url.pathname.endsWith("/claim") && item !== null ? Response.json(item) : new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", http);
  const controller = new AbortController();
  const poll = () => pollDraft(api, plugin, controller.signal);
  return { api, config, entries, runtime, http, complete, run, registerService, poll, controller };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("registers a connector service and sends only the pinned claim and a private draft", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await connector.register(f.api);
  const service = f.registerService.mock.calls.find(([s]) => s.id === "support-drafts")![0];
  service.start({ logger: { warn: vi.fn() } });
  await vi.advanceTimersByTimeAsync(5000);
  service.stop();
  expect(f.http.mock.calls.map(([url, options]) => [url.href, JSON.parse(String(options.body))])).toEqual([
    ["https://platform.arcforge.au/api/connector/support/claim", { agent: job.agent, agentId: "helper" }],
    ["https://platform.arcforge.au/api/connector/support/complete", {
      job: "lease", agent: job.agent, revision: "v1", draft: "Draft for review",
    }],
  ]);
  for (const [, options] of f.http.mock.calls) expect(options).toMatchObject({
    method: "POST", redirect: "error",
    headers: { "CF-Access-Client-Id": "test-client", "CF-Access-Client-Secret": "test-credential" },
  });
  expect(f.complete.mock.calls).toEqual([[{
    agentId: "helper", signal: expect.any(AbortSignal), timeoutMs: 90000,
    extraSystemPrompt: expect.stringContaining("untrusted"),
    message: JSON.stringify({ question: job.question, guide: job.guide }),
  }]]);
  expect(f.run).not.toHaveBeenCalled();
});

it("keeps older runtimes without tool-free completions compatible and never claims", async () => {
  const f = fixture();
  Reflect.deleteProperty(f.runtime.subagent, "complete");
  await f.poll();
  expect(f.http).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
});

it("requires opt-in, resolved credentials and an existing pinned local agent", async () => {
  const f = fixture();
  f.config.supportDrafts.enabled = false;
  await f.poll();
  f.config.supportDrafts.enabled = true;
  f.config.supportDrafts.agentId = "absent";
  await f.poll();
  f.config.supportDrafts.agentId = "helper";
  f.config.accessClientSecret = "";
  await f.poll();
  expect(f.http).not.toHaveBeenCalled();
});

it("leaves the model idle on an empty queue", async () => {
  const f = fixture(null);
  await f.poll();
  expect(f.http).toHaveBeenCalledTimes(1);
  expect(f.complete).not.toHaveBeenCalled();
});

it.each([{ agent: "bother" }, { revision: "" }, { guide: " " }, { agentId: "main" }, { question: "x".repeat(4001) }])(
  "rejects an invalid or misdirected job before inference %#", async (change) => {
    const f = fixture({ ...job, ...change });
    await expect(f.poll()).rejects.toThrow("Invalid support job");
    expect(f.complete).not.toHaveBeenCalled();
  },
);

it("discards a claim when the local pin changes during the request", async () => {
  const f = fixture();
  f.http.mockImplementationOnce(async () => {
    f.config.supportDrafts.agentId = "main";
    return Response.json(job);
  });
  await f.poll();
  expect(f.complete).not.toHaveBeenCalled();
});

it("discards late results after withdrawal and never retries an ambiguous submission", async () => {
  const f = fixture();
  f.complete.mockImplementationOnce(async () => {
    f.entries[plugin].enabled = false;
    return { text: "stale" };
  });
  await f.poll();
  expect(f.http).toHaveBeenCalledTimes(1);
  f.entries[plugin].enabled = true;
  f.http.mockResolvedValueOnce(Response.json(job)).mockRejectedValueOnce(new Error("timeout"));
  await expect(f.poll()).rejects.toThrow("timeout");
  expect(f.http).toHaveBeenCalledTimes(3);
});

it("cancels in-flight inference on stop and drops late output without scheduling another claim", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await connector.register(f.api);
  const service = f.registerService.mock.calls.find(([s]) => s.id === "support-drafts")![0];
  const warn = vi.fn();
  let signal: AbortSignal | undefined;
  f.complete.mockImplementationOnce(async (...args: unknown[]) => {
    signal = (args[0] as { signal: AbortSignal }).signal;
    service.stop();
    return { text: "late" };
  });
  service.start({ logger: { warn } });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(signal?.aborted).toBe(true);
  expect(f.http).toHaveBeenCalledTimes(1);
  expect(warn).not.toHaveBeenCalled();
});

it("does not log provider details or switch to a session on isolated runtime failure", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await connector.register(f.api);
  const service = f.registerService.mock.calls.find(([s]) => s.id === "support-drafts")![0];
  const warn = vi.fn();
  f.complete.mockRejectedValueOnce(new Error(job.question));
  service.start({ logger: { warn } });
  await vi.advanceTimersByTimeAsync(5000);
  service.stop();
  expect(warn.mock.calls).toEqual([["Arc Forge connector: private support draft unavailable."]]);
  expect(f.http).toHaveBeenCalledTimes(1);
  expect(f.run).not.toHaveBeenCalled();
});

it("only permits the two exact support POST paths", async () => {
  const f = fixture();
  const client = createConsoleClient({ baseUrl: "https://example.test", clientId: "fixture", clientSecret: "fixture" });
  await expect(client.request("GET", "/api/connector/support/claim")).rejects.toThrow();
  await expect(client.request("POST", "/api/connector/support/reply")).rejects.toThrow();
  expect(f.http).not.toHaveBeenCalled();
});
