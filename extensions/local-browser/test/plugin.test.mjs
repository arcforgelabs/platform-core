import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "openclaw/plugin-sdk/plugin-entry") {
      return { shortCircuit: true, url: "data:text/javascript,export const definePluginEntry=x=>x" };
    }
    if (specifier === "openclaw/plugin-sdk/gateway-method-runtime") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const dispatchGatewayMethod=(method,chat)=>({ok:method==='chat.send',payload:{runId:chat.idempotencyKey}})",
      };
    }
    return nextResolve(specifier, context);
  },
});
const { default: plugin } = await import("../index.mjs");
hooks.deregister();

test("grants the admitted turn access to only its own desktop connection", async () => {
  const methods = new Map();
  let createTool;
  plugin.register({
    session: { controls: { registerControlUiDescriptor() {} } },
    registerGatewayMethod: (name, handler) => methods.set(name, handler),
    registerTool: factory => { createTool = factory; },
  });
  const desktop = { connId: "desktop", connectionSignal: new AbortController().signal };
  const other = { ...desktop, connId: "other" };
  const sessionKey = "agent:main:desktop";
  const suppliedRunId = "fixture-run";
  let accepted;
  const tabId = "fixture-tab";
  const request = (method, params, client = desktop) =>
    methods.get("robo-local-browser." + method)({ params, client, respond(ok, payload) {
      assert.ok(ok);
      accepted = payload;
    } });
  await request("send", { chat: { sessionKey, idempotencyKey: suppliedRunId, message: "Use this tab" }, tabId });
  const runId = accepted.runId;
  assert.notEqual(runId, suppliedRunId);
  await request("send", { chat: { sessionKey, idempotencyKey: suppliedRunId, message: "Retry" }, tabId }, other);
  assert.equal(accepted.runId, runId);
  await assert.rejects(
    createTool({ runId: suppliedRunId, sessionKey }).execute("call", { kind: "inspect" }),
    /no local browser tab/,
  );
  await assert.rejects(request("poll", { runId }, other), /turn is closed/);
  await assert.rejects(
    createTool({ runId, sessionKey: "another-chat" }).execute("call", { kind: "inspect" }),
    /no local browser tab/,
  );
  const tool = createTool({ runId, sessionKey });
  for (const action of [{ kind: "inspect" }, { kind: "click", x: 7, y: 8 }, { kind: "type", text: "Test" }]) {
    const command = request("poll", { runId });
    const done = tool.execute("call", action);
    const received = await command;
    assert.deepEqual(received.action, action);
    assert.equal(received.tabId, tabId);
    assert.ok(received.deadline > Date.now());
    assert.throws(() => request("reply", { runId, id: "another-action", result: { ok: true } }), /no longer pending/);
    assert.throws(() => request("claim", { runId, id: received.id }, other), /turn is closed/);
    assert.ok(request("claim", { runId, id: received.id }).leaseMs > 0);
    request("reply", { runId, id: received.id, result: { ok: true, page: { title: "Test" } } });
    assert.ok((await done).content[0].text);
  }
  const cancelled = new AbortController();
  const command = request("poll", { runId });
  const done = tool.execute("call", { kind: "click", x: 7, y: 8 }, cancelled.signal);
  const action = await command;
  cancelled.abort();
  await assert.rejects(done, /cancelled/);
  assert.throws(() => request("claim", { runId, id: action.id }), /no longer pending/);
  request("close", { runId });
  await assert.rejects(tool.execute("call", { kind: "inspect" }), /no local browser tab/);
});

test("keeps completed handoffs with their own inline invocation and originating connection", async () => {
  const methods = new Map();
  const events = [];
  let toolFactory;
  let runId;
  plugin.register({
    session: { controls: { registerControlUiDescriptor(descriptor) {
      assert.equal(descriptor.id, "browser-handoff");
      assert.equal(descriptor.surface, "inline");
    } } },
    inlineView: (viewId, payload, options) => ({
      details: { pluginInlineView: { viewId, payload, ...options } },
    }),
    registerGatewayMethod: (name, handle) => methods.set(name, handle),
    registerTool: factory => { toolFactory = factory; },
  });
  const desktop = { connId: "desktop", connectionSignal: new AbortController().signal };
  const other = { connId: "other", connectionSignal: new AbortController().signal };
  const sessionKey = "agent:main:desktop";
  const request = (method, params, client = desktop) =>
    methods.get("robo-local-browser." + method)({
      client, params,
      context: { broadcastToConnIds: (_name, payload, ids) => events.push({ payload, ids }) },
      respond: (ok, payload) => { assert.ok(ok); runId = payload.runId; },
    });

  assert.deepEqual(request("handoff.list"), []);
  const start = async (tabId, idempotencyKey = tabId) => {
    await request("send", { chat: { sessionKey, idempotencyKey, message: "Use this tab" }, tabId });
    return toolFactory({ runId, sessionKey });
  };
  const first = await start("original-tab");
  const firstRunId = runId;
  const waiting = first.execute("call", { kind: "handoff", reason: "sign-in" });
  const [pending] = request("handoff.list");
  assert.equal(pending.tabId, "original-tab");
  assert.equal(pending.toolCallId, "call");
  assert.deepEqual(events.at(-1), { payload: pending, ids: new Set([desktop.connId]) });
  assert.deepEqual(request("handoff.list", {}, other), []);
  const sameTab = await start("original-tab", "other-turn");
  const click = { kind: "click", x: 2, y: 3 };
  await assert.rejects(sameTab.execute("overlap", click), /user has control/);
  const resolution = { runId: firstRunId, id: pending.id, outcome: "completed" };
  assert.throws(() => request("handoff.resolve", resolution, other), /turn is closed/);
  request("handoff.resolve", resolution);
  assert.deepEqual((await waiting).details, {
    status: "completed",
    inspectBeforeActing: true,
    pluginInlineView: {
      viewId: "browser-handoff",
      payload: { id: pending.id },
      version: 1,
      summary: "Browser control returned",
    },
  });
  assert.deepEqual(events.at(-1), {
    payload: { id: pending.id, outcome: "completed" }, ids: new Set([desktop.connId]),
  });
  await assert.rejects(sameTab.execute("overlap", click), /Inspect the tab/);
  const newTurn = await start("original-tab", "after-handoff");
  const newRunId = runId;
  await assert.rejects(newTurn.execute("after-handoff", click), /Inspect the tab/);
  const inspected = newTurn.execute("fresh-inspection", { kind: "inspect" });
  const command = await request("poll", { runId: newRunId });
  request("claim", { runId: newRunId, id: command.id });
  request("reply", { runId: newRunId, id: command.id, result: { ok: true, page: {} } });
  await inspected;
  request("close", { runId: firstRunId });
  const receipt = { ...pending, state: "completed" };
  assert.deepEqual(request("handoff.list"), [receipt]);
  assert.deepEqual(request("handoff.list", {}, other), []);

  const second = await start("second-tab");
  const skipped = second.execute("call", { kind: "handoff", reason: "verification" });
  const [, secondPending] = request("handoff.list");
  request("handoff.resolve", { runId, id: secondPending.id, outcome: "skipped" });
  assert.deepEqual((await skipped).details, { status: "skipped" });
  assert.deepEqual(request("handoff.list"), [receipt]);

  const next = await start("latest-tab");
  const finished = next.execute("call", { kind: "handoff", reason: "other" });
  const [, latest] = request("handoff.list");
  request("handoff.resolve", { runId, id: latest.id, outcome: "completed" });
  await finished;
  assert.deepEqual(request("handoff.list"), [receipt, { ...latest, state: "completed" }]);
});
