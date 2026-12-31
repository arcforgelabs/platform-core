import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MASCOTS } from "./mascots.js";
import { describePicture, mascotAvatar, mascotPng } from "./picture.js";
import { syncOnce, type Box } from "./service.js";
import type { BoxConfig, Wanted } from "./sync.js";
import { ConsoleError, createConsoleClient, type ConsoleClient } from "./tickets.js";

// A fake console that keeps the wanted state and the last report, with the
// same rules as the platform worker: 204 when nothing is newer, and a user
// change reported as "kept" becomes the next wanted version.
function fakeConsole(fields: Record<string, unknown>) {
  const c = { version: 1, fields: { ...fields }, reports: [] as any[], name_revision: undefined as Wanted["name_revision"] };
  const client: ConsoleClient = {
    async request(method, path, body) {
      if (method === "GET") {
        const after = Number(new URL(path, "https://x").searchParams.get("after"));
        return c.version > after ? { box: "cqrs00", contract: 1, version: c.version, fields: { ...c.fields }, name_revision: c.name_revision } : null;
      }
      const r = body as any;
      if (r.applied_version > c.version) throw new ConsoleError(409, "stale");
      c.reports.push(r);
      const adopt = Object.entries(r.results).filter(([n, v]) => v === "kept" && n !== "telemetry.metrics" && n !== "update.channel");
      if (adopt.length && r.applied_version === c.version) {
        for (const [n] of adopt) c.fields[n] = r.fields[n];
        c.version++;
        if (adopt.some(([n]) => n === "agent.name")) c.name_revision = { version: c.version, source: "gateway" };
      }
      return { ok: true };
    },
  };
  return { c, client };
}

function fakeBox(cfg: BoxConfig): Box & { cfg: BoxConfig; writes: number } {
  const b = {
    cfg,
    writes: 0,
    read: () => structuredClone(b.cfg),
    write: async (mutate: (d: BoxConfig) => void) => {
      const draft = structuredClone(b.cfg);
      mutate(draft);
      b.cfg = draft;
      b.writes++;
    },
    agentId: (c: BoxConfig) => Object.keys(c.agents?.entries ?? {})[0],
    openclawVersion: "2026.11.10",
  };
  return b;
}

const dir = () => mkdtempSync(join(tmpdir(), "connector-"));

describe("settings line", () => {
  it("applies the console's wanted settings and reports them", async () => {
    const { c, client } = fakeConsole({ "agent.name": "Reef", "agent.picture": { source: "mascot", mascot: "lobster" }, "update.channel": "beta", "update.auto": true, "telemetry.metrics": true });
    const box = fakeBox({ agents: { entries: { main: { workspace: "/state/workspace", agentDir: "/state/agents/main" } } } });
    const out = await syncOnce(client, box, dir());
    expect(out.applied_version).toBe(1);
    expect(box.cfg.agents?.entries?.main.identity).toMatchObject({ name: "Reef", avatar: mascotAvatar("lobster") });
    expect(box.cfg.agents?.entries?.main).toMatchObject({
      name: "Reef", workspace: "/state/workspace", agentDir: "/state/agents/main",
    });
    expect(box.cfg.update).toEqual({ channel: "beta", auto: { enabled: true } });
    expect(box.cfg.diagnostics).toEqual({ otel: { metrics: true } });
    const report = c.reports[0];
    expect(report.fields["agent.picture"]).toEqual({ source: "mascot", mascot: "lobster" });
    expect(Object.values(report.results)).toEqual(["applied", "applied", "applied", "applied", "applied"]);
    expect(report.status).toEqual({ openclaw: "2026.11.10", connector: "0.2.0", observed_at: expect.any(Number) });
  });

  it("reports a later OpenClaw identity change and keeps it on subsequent polls", async () => {
    const { c, client } = fakeConsole({ "agent.name": "Reef" });
    const box = fakeBox({ agents: { entries: { main: {} } } });
    const state = dir();
    await syncOnce(client, box, state);
    box.cfg.agents!.entries!.main.identity!.name = "Shelly";
    await syncOnce(client, box, state);
    await syncOnce(client, box, state);
    expect(c.reports[1].results["agent.name"]).toBe("kept");
    expect(c.reports[2].fields["agent.name"]).toBe("Shelly");
    expect(box.writes).toBe(1);
  });

  it("preserves a local name when its report races an unrelated Console change", async () => {
    const { c, client } = fakeConsole({ "agent.name": "Reef" });
    const box = fakeBox({ agents: { entries: { main: {} } } });
    const state = dir();
    await syncOnce(client, box, state);
    box.cfg.agents!.entries!.main.identity!.name = "Shelly";
    const racingClient: ConsoleClient = {
      request(method, path, body) {
        if (method === "POST") {
          c.fields["update.auto"] = true;
          c.version++;
        }
        return client.request(method, path, body);
      },
    };
    await syncOnce(racingClient, box, state);
    expect(c.fields["agent.name"]).toBe("Reef");
    await syncOnce(client, box, state);
    expect(c.reports[2].results["agent.name"]).toBe("kept");
    expect(c.fields["agent.name"]).toBe("Shelly");
    expect(box.cfg.agents?.entries?.main.identity?.name).toBe("Shelly");
    expect(box.cfg.update?.auto?.enabled).toBe(true);
  });

  it("applies a newer Console change to the same field after a stale local report", async () => {
    const { c, client } = fakeConsole({ "agent.name": "Reef" });
    const box = fakeBox({ agents: { entries: { main: {} } } });
    const state = dir();
    await syncOnce(client, box, state);
    box.cfg.agents!.entries!.main.identity!.name = "Shelly";
    const racingClient: ConsoleClient = {
      request(method, path, body) {
        if (method === "POST") {
          c.fields["agent.name"] = "Shelly";
          c.version++;
          c.name_revision = { version: c.version, source: "console" };
        }
        return client.request(method, path, body);
      },
    };
    await syncOnce(racingClient, box, state);
    box.cfg.agents!.entries!.main.identity!.name = "Harbour";
    await syncOnce(client, box, state);
    expect(c.reports[2].results["agent.name"]).toBe("applied");
    expect(box.cfg.agents?.entries?.main.identity?.name).toBe("Shelly");
  });

  it("waits for the gateway to publish a saved name before reporting it", async () => {
    const { c, client } = fakeConsole({ "agent.name": "Reef" });
    const box = fakeBox({ agents: { entries: { main: {} } } });
    const before = box.read();
    const read = box.read;
    const write = box.write;
    box.write = async (mutate) => {
      await write(mutate);
      box.read = () => {
        box.read = read;
        return before;
      };
    };
    await syncOnce(client, box, dir());
    expect(c.reports[0].results["agent.name"]).toBe("applied");
    expect(c.reports[0].fields["agent.name"]).toBe("Reef");
  });

  it("never puts a reported local name back over a newer local edit", async () => {
    const { c, client } = fakeConsole({ "agent.name": "Reef" });
    const box = fakeBox({ agents: { entries: { main: {} } } });
    const state = dir();
    await syncOnce(client, box, state);
    box.cfg.agents!.entries!.main.identity!.name = "Shelly";
    await syncOnce(client, box, state);
    box.cfg.agents!.entries!.main.identity!.name = "Harbour";
    await syncOnce(client, box, state);
    expect(c.reports[2].results["agent.name"]).toBe("kept");
    expect(c.fields["agent.name"]).toBe("Harbour");
    expect(box.writes).toBe(1);
  });

  it("recognizes the echo after the Worker accepts a local name but its response is lost", async () => {
    const { c, client } = fakeConsole({ "agent.name": "Reef" });
    const box = fakeBox({ agents: { entries: { main: {} } } });
    const state = dir();
    await syncOnce(client, box, state);
    box.cfg.agents!.entries!.main.identity!.name = "Shelly";
    const droppedResponse: ConsoleClient = {
      async request(method, path, body) {
        const result = await client.request(method, path, body);
        if (method === "POST") throw new Error("response lost");
        return result;
      },
    };
    await expect(syncOnce(droppedResponse, box, state)).rejects.toThrow("response lost");
    expect(c.fields["agent.name"]).toBe("Shelly");
    box.cfg.agents!.entries!.main.identity!.name = "Harbour";
    await syncOnce(client, box, state);
    expect(c.fields["agent.name"]).toBe("Harbour");
    expect(box.writes).toBe(1);
  });

  it("retries an unconfirmed Console rename and repairs a stale display name", async () => {
    const { c, client } = fakeConsole({ "agent.name": "Reef" });
    const box = fakeBox({ agents: { entries: { main: { name: "Earlier", identity: { name: "Reef" } } } } });
    const state = dir();
    await syncOnce(client, box, state);
    expect(box.cfg.agents!.entries!.main.name).toBe("Reef");
    box.cfg.agents!.entries!.main.identity!.name = "Shelly";
    c.fields["agent.name"] = "Tidepool";
    c.version++;
    const write = box.write;
    box.write = async () => { throw new Error("config write failed"); };
    await syncOnce(client, box, state);
    expect(c.reports[1].results["agent.name"]).toBe("failed");
    box.write = write;
    await syncOnce(client, box, state);
    expect(c.reports[2].results["agent.name"]).toBe("applied");
    expect(box.cfg.agents!.entries!.main.identity!.name).toBe("Tidepool");
  });

  it("keeps a user's own change in the box, and the console takes it on", async () => {
    const { c, client } = fakeConsole({ "update.auto": false, "telemetry.metrics": true });
    const box = fakeBox({ agents: { entries: { main: {} } } });
    const state = dir();
    await syncOnce(client, box, state);
    // The user changes both in the box.
    box.cfg.update!.auto!.enabled = true;
    box.cfg.diagnostics!.otel!.metrics = false;
    await syncOnce(client, box, state);
    expect(c.reports[1].results).toEqual({ "update.auto": "kept", "telemetry.metrics": "applied" });
    expect(box.cfg.update!.auto!.enabled).toBe(true);
    // Platform-owned: put back.
    expect(box.cfg.diagnostics!.otel!.metrics).toBe(true);
    // The console now wants the user's value; the next run is in step and writes nothing.
    expect(c.fields["update.auto"]).toBe(true);
    const writes = box.writes;
    await syncOnce(client, box, state);
    expect(c.reports[2].results["update.auto"]).toBe("applied");
    expect(box.writes).toBe(writes);
  });

  it("reports a custom picture it cannot copy yet as failed and changes nothing", async () => {
    const { c, client } = fakeConsole({ "agent.picture": { source: "custom", sha256: "a".repeat(64), type: "image/png", bytes: 10 } });
    const box = fakeBox({ agents: { entries: { main: { identity: { emoji: "🦞" } } } } });
    await syncOnce(client, box, dir());
    expect(c.reports[0].results).toEqual({ "agent.picture": "failed" });
    expect(c.reports[0].fields["agent.picture"]).toEqual({ source: "emoji", emoji: "🦞" });
    expect(box.cfg.agents?.entries?.main.identity).toEqual({ emoji: "🦞" });
  });

  it("leaves out values the contract cannot carry", async () => {
    const { c, client } = fakeConsole({});
    const box = fakeBox({ agents: { entries: { main: { identity: { name: "two\nlines" } } } }, update: { channel: "extended-stable" } });
    await syncOnce(client, box, dir());
    expect(c.reports[0].fields).toEqual({ "agent.picture": { source: "none" } });
  });

  it("starts again from version 0 when the console does not know its version", async () => {
    const { c, client } = fakeConsole({ "update.auto": true });
    const box = fakeBox({});
    const state = dir();
    await syncOnce(client, box, state);
    c.version = 0; // the console was restored
    c.fields = {};
    await expect(syncOnce(client, box, state)).rejects.toThrow("stale");
    c.version = 1;
    c.fields = { "update.auto": false };
    await syncOnce(client, box, state);
    expect(box.cfg.update?.auto?.enabled).toBe(false);
  });
});

describe("picture", () => {
  it("draws the mascot as a PNG with the 10% tint and pixel gaps", () => {
    const png = mascotPng("lobster");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    // Read back the pixels: IDAT starts after the 8-byte signature and IHDR (25 bytes).
    const len = png.readUInt32BE(33);
    const raw = inflateSync(png.subarray(41, 41 + len));
    const at = (x: number, y: number) => [...raw.subarray(y * (512 * 4 + 1) + 1 + x * 4, y * (512 * 4 + 1) + 1 + x * 4 + 4)];
    expect(at(0, 0)).toEqual([255, 85, 48, 26]); // background: accent at 10%
    expect(at(112 + 24 + 1, 112 + 1)).toEqual([255, 85, 48, 255]); // lobster row 0, col 1
    expect(at(112 + 24 + 22, 112 + 1)).toEqual([255, 85, 48, 26]); // the gap
  });

  it("reads pictures back in contract terms", () => {
    expect(describePicture({ avatar: "https://x.example/a.png" })).toEqual({ source: "remote" });
    expect(describePicture({ avatar: "avatars/me.png" })).toBeUndefined();
    expect(describePicture(undefined)).toEqual({ source: "none" });
    const custom = describePicture({ avatar: "data:image/png;base64,AAAA" });
    expect(custom).toMatchObject({ source: "custom", type: "image/png", bytes: 3 });
  });

  it("has the same mascots as the console", () => {
    const file = join(import.meta.dirname, "../../../ui/src/components/mascots.json");
    if (!existsSync(file)) return; // the published package has no console copy
    expect(MASCOTS).toEqual(JSON.parse(readFileSync(file, "utf8")));
  });
});

describe("console client", () => {
  it("calls only the connector's own routes and treats 204 as nothing new", async () => {
    const client = createConsoleClient({ baseUrl: "https://console.example", clientId: "id", clientSecret: "s", fetchImpl: (async () => new Response(null, { status: 204 })) as typeof fetch });
    expect(await client.request("GET", "/api/connector/wanted?after=3")).toBeNull();
    await expect(client.request("GET", "/api/accounts/x")).rejects.toThrow("own console routes");
    await expect(client.request("GET", "/api/connector/wantedx")).rejects.toThrow("own console routes");
  });
});
