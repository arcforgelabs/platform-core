import assert from "node:assert/strict";
import test from "node:test";
import { registerCoordinator } from "../coordinator.js";

const coordinator = { sessionKey: "agent:coord:dashboard:coordinator", sessionId: "coord-1" };
const worker = { sessionKey: "agent:work:dashboard:worker", sessionId: "work-1" };
const config = { coordinator, workers: [worker] };
const classifiers = {
  isYieldedWaiting: (data) => data.waiting === true,
  classify: ({ phase }) => ({ status: phase === "end" ? "ok" : "error" }),
};

function fixture({ claims = new Set(), bindings = new Map(), pluginConfig = config, beforeClaim, capture, enqueue } = {}) {
  const entries = new Map([coordinator, worker].map((s) => [s.sessionKey, { sessionId: s.sessionId }]));
  const wakes = [];
  const warnings = [];
  const target = Object.freeze({});
  let guard;
  let subscription;
  let service;
  registerCoordinator({
    pluginConfig,
    on: (name, fn) => { assert.equal(name, "before_tool_call"); guard = fn; },
    registerService: (value) => { service = value; },
    logger: { warn: (line) => warnings.push(line) },
    agent: { events: { registerAgentEventSubscription: (value) => { subscription = value; } } },
    runtime: {
      agent: { session: { getSessionEntryAsync: async ({ sessionKey }) => entries.get(sessionKey) } },
      state: {
        openKeyedStoreV2({ namespace }) {
          if (namespace === "session-generations-v1") {
            return {
              lookup: async (key) => bindings.get(key),
              async registerIfAbsent(key, value) {
                if (bindings.has(key)) return false;
                bindings.set(key, value);
                return true;
              },
            };
          }
          return {
            async registerIfAbsent(key) {
              await beforeClaim?.();
              if (claims.has(key)) return false;
              claims.add(key);
              return true;
            },
          };
        },
      },
      system: {
        async captureSessionEventTarget() {
          capture?.(entries);
          return target;
        },
        enqueueSessionEvent(text, options) {
          wakes.push({ text, options });
          return enqueue?.() ?? {
            accepted: Promise.resolve({ ok: true }),
            settled: Promise.resolve({ status: "completed" }),
          };
        },
      },
    },
  }, classifiers);
  return { entries, wakes, target, warnings, guard, subscription, start: () => service.start(), event: (event) => subscription.handle(event) };
}

function lifecycle(phase, overrides = {}) {
  return {
    ...worker,
    stream: "lifecycle",
    runId: "worker-run-1",
    ts: 2000,
    ...overrides,
    data: { phase, startedAt: 1000, executionSettled: true, ...overrides.data },
  };
}

async function run(f, finish = lifecycle("end")) {
  await f.start();
  await f.event(lifecycle("start"));
  await f.event(finish);
}

test("no config is idle; overlapping roles and noncanonical destinations are refused", () => {
  assert.equal(fixture({ pluginConfig: {} }).subscription, undefined);
  assert.throws(() => fixture({ pluginConfig: { coordinator, workers: [coordinator] } }), /distinct/);
  assert.throws(() => fixture({ pluginConfig: { coordinator: { ...coordinator, sessionKey: "global" }, workers: [worker] } }), /canonical/);
});

test("only the matching final execution wakes the exact session, with bounded non-authority metadata", async () => {
  const f = fixture();
  await f.start();
  assert.equal(f.subscription.payload, "metadata");
  await f.event(lifecycle("end")); // not observed starting in this plugin instance
  await f.event(lifecycle("start"));
  await f.event(lifecycle("end", coordinator));
  await f.event(lifecycle("end", { sessionKey: "agent:work:dashboard:other" }));
  await f.event(lifecycle("end", { sessionId: "rotated" }));
  await f.event(lifecycle("error", { data: { executionSettled: false } }));
  await f.event(lifecycle("end", { data: { waiting: true } }));
  assert.equal(f.wakes.length, 0);
  await f.event(lifecycle("error", { data: { error: "private message", text: "private transcript" } }));
  assert.equal(f.wakes.length, 1);
  const [{ text, options }] = f.wakes;
  assert.deepEqual(options, { agentId: "coord", sessionKey: coordinator.sessionKey, expectedTarget: f.target });
  assert.deepEqual(JSON.parse(text.split("\n")[1]), { workerSessionKey: worker.sessionKey, runId: "worker-run-1", outcome: "failed" });
  assert.doesNotMatch(text, /private|steady-token/);
  assert.match(text, /Never send this follow-up into a tracked worker session/);
});

test("superseded observations cannot wake even if their start is replayed", async () => {
  const f = fixture();
  await f.start();
  const newer = { runId: "new-run", ts: 3000, data: { startedAt: 2500 } };
  await f.event(lifecycle("start"));
  await f.event(lifecycle("start", newer));
  await f.event(lifecycle("start", { ts: 3500 }));
  await f.event(lifecycle("end"));
  assert.equal(f.wakes.length, 0);
  await f.event(lifecycle("end", newer));
  assert.equal(f.wakes.length, 1);
});

test("reset or archive refuses the old configured generation", async () => {
  for (const [changed, entry] of [
    [coordinator, { sessionId: "replacement" }],
    [coordinator, { sessionId: coordinator.sessionId, lifecycleRevision: "changed" }],
    [worker, { sessionId: worker.sessionId, archivedAt: 2000 }],
  ]) {
    const f = fixture({ capture: (entries) => entries.set(changed.sessionKey, entry) });
    await run(f);
    assert.equal(f.wakes.length, 0);
  }
});

test("simultaneous duplicates and replay through a new plugin instance do not hand off twice", async () => {
  const claims = new Set();
  const f = fixture({ claims });
  await f.start();
  await f.event(lifecycle("start"));
  await Promise.all([f.event(lifecycle("end")), f.event(lifecycle("end"))]);
  assert.equal(f.wakes.length, 1);
  const fresh = fixture({ claims });
  await run(fresh);
  assert.equal(fresh.wakes.length, 0);
});

test("an unknown enqueue result is never retried, even after reload", async () => {
  const claims = new Set();
  const f = fixture({ claims, enqueue: () => { throw new Error("unknown receipt"); } });
  await run(f);
  assert.equal(f.wakes.length, 1);
  assert.equal(f.warnings.length, 1);
  const fresh = fixture({ claims });
  await run(fresh);
  assert.equal(fresh.wakes.length, 0);
});

test("a state failure makes no handoff and leaves a bounded diagnostic", async () => {
  const f = fixture({ beforeClaim: () => { throw new Error("state unavailable / private details"); } });
  await run(f);
  assert.equal(f.wakes.length, 0);
  assert.equal(f.warnings.length, 1);
  assert.doesNotMatch(f.warnings[0], /private details/);
});

test("a same-ID reset stays unbound even after a new plugin instance starts", async () => {
  const bindings = new Map();
  const original = fixture({ bindings });
  await original.start();
  const fresh = fixture({ bindings });
  fresh.entries.set(coordinator.sessionKey, { sessionId: coordinator.sessionId, lifecycleRevision: "reset" });
  await run(fresh);
  assert.equal(fresh.wakes.length, 0);
});

test("coordinator cannot use sessions_send to retrigger itself or a tracked worker", async () => {
  const f = fixture();
  await run(f);
  const check = (params, source = coordinator) => f.guard({ toolName: "sessions_send", params }, source);
  for (const params of [worker, coordinator, { label: "worker" }, { agentId: "work" },
    { sessionKey: "dashboard:worker" }, { sessionKey: worker.sessionKey.toUpperCase() }]) {
    assert.equal((await check(params)).block, true);
  }
  assert.equal(await check({ sessionKey: "agent:work:dashboard:owner" }), undefined);
  assert.equal(await check(worker, { sessionKey: "agent:coord:dashboard:other" }), undefined);
});

test("send restriction does not transfer on replacement or same-ID reset", async () => {
  const f = fixture();
  await f.start();
  for (const entry of [{ sessionId: "new" }, { sessionId: coordinator.sessionId, lifecycleRevision: "reset" }]) {
    f.entries.set(coordinator.sessionKey, entry);
    assert.equal(await f.guard({ toolName: "sessions_send", params: worker }, { ...coordinator, ...entry }), undefined);
  }
});
