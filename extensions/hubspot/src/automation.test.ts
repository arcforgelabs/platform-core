import { describe, expect, it, vi } from "vitest";
import { registerAutomation, SOURCE } from "./automation.js";

const batch = (["call", "note"] as const).map(kind => ({
  eventId: kind + "-1", change: { kind, objectId: "123", portalId: "7", reasons: ["test"] },
}));

function fixture() {
  const config = { agentId: "test-agent", portalId: "7" };
  const source = { jobId: "one", enabled: true, sourceIdentity: "first", options: { ...config } };
  const jobs: any[] = [];
  const records = new Map<string, any>();
  const runEvent = vi.fn(async (_id: string, _input: any) => ({ kind: "transferred" }));
  const cron = {
    list: async () => jobs, readEventSources: async () => [source], runEvent,
    add: async (job: any) => jobs.push({ ...job, id: source.jobId }),
  };
  const enqueueAuthorized = vi.fn(async (id: string, payload: any, options: any) => {
    options.assertCurrent();
    if (records.has(id)) return { kind: "pending" };
    records.set(id, { id, payload, queueName: "hubspot", claim: { token: "claim" } });
    return { kind: "accepted" };
  });
  const queue = {
    enqueueAuthorized,
    enqueueBatchAuthorized: (entries: any[], options: any) =>
      Promise.all(entries.map(({ id, payload }) => enqueueAuthorized(id, payload, options))),
  };
  let service: any, drain: any;
  const admit = registerAutomation({
    registerService(s: any) { service = s; },
    runtime: { state: {
      openChannelIngressQueue: () => queue,
      openChannelIngressDrain(options: any) {
        drain = options;
        return { waitForIdle: async () => {}, dispose() {} };
      },
    } },
  } as any, () => ({ ...config }));
  const ctx = {
    getCron: () => cron, logger: { warn() {} },
    scheduler: { signal: new AbortController().signal, now: () => 123, schedule() {} },
  };
  return { admit, start: () => service.start(ctx), stop: () => service.stop(), jobs, runEvent,
    source, records, config, drain: () => drain };
}

describe("HubSpot native automation", () => {
  it("shares one isolated job and a single lane across records, retries and service restarts", async () => {
    const f = fixture();
    await f.start();
    await f.admit(batch);
    await f.stop();
    await expect(f.admit(batch)).rejects.toThrow();
    await f.start();
    await f.admit(batch);
    expect(f.jobs).toHaveLength(1);
    expect(f.jobs[0]).toMatchObject({ name: "HubSpot", agentId: "test-agent", sessionTarget: "isolated",
      schedule: { kind: "event", source: SOURCE }, delivery: { mode: "none" } });
    expect(f.records.size).toBe(2);
    expect(f.drain().startLimit).toBe(1);
    const [call, note] = [...f.records.values()];
    expect(f.drain().deriveLaneKey(call)).toBe(f.drain().deriveLaneKey(note));
    f.runEvent.mockResolvedValueOnce({ kind: "pending" });
    expect(await f.drain().dispatchClaimedEvent(call)).toEqual({ kind: "pending" });
    for (const record of [call, note]) {
      expect(await f.drain().dispatchClaimedEvent(record)).toEqual({ kind: "transferred" });
      const [jobId, { claim, assertCurrent, ...input }] = f.runEvent.mock.calls.at(-1)!;
      expect({ jobId, ...input }).toEqual(record.payload);
      expect(claim).toEqual({ id: record.id, queueName: "hubspot", token: "claim" });
      assertCurrent();
    }
  });

  it("waits while paused and persists a replacement claim when resume rotates the identity", async () => {
    const f = fixture();
    await f.start();
    await f.admit(batch);
    const [call] = [...f.records.values()];
    f.source.enabled = false;
    f.source.sourceIdentity = "paused";
    expect(await f.drain().dispatchClaimedEvent(call)).toEqual({ kind: "pending" });
    f.source.enabled = true;
    f.source.sourceIdentity = "resumed";
    for (let i = 0; i < 2; i++) {
      expect(await f.drain().dispatchClaimedEvent(call)).toEqual({ kind: "completed" });
    }
    expect(f.records.size).toBe(3);
    expect(f.runEvent).not.toHaveBeenCalled();
    const replacement = [...f.records.values()].at(-1);
    expect(replacement.payload.sourceIdentity).toBe("resumed");
    await f.drain().dispatchClaimedEvent(replacement);
    expect(f.runEvent).toHaveBeenCalledTimes(1);
  });

  it("rejects changed ownership and ambiguous jobs", async () => {
    const f = fixture();
    await f.start();
    await f.admit(batch);
    f.source.options.portalId = "8";
    await expect(f.admit(batch)).rejects.toThrow();
    await expect(f.drain().dispatchClaimedEvent([...f.records.values()][0])).rejects.toThrow();
    expect(f.runEvent).not.toHaveBeenCalled();
    await f.stop();
    f.jobs.push({ ...f.jobs[0], id: "another" });
    await expect(f.start()).rejects.toThrow(/Expected one/);
  });
});
