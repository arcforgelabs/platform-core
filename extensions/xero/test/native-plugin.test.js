import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import plugin from "../index.js";
import {
  connectionState,
  MAX_ATTACHMENT_DOWNLOAD_BYTES,
  childEnvironment,
  connectorRoot,
  readOauthContract,
  readStatus,
  redact,
  runEvidenceAttachments,
  runEvidenceAudit,
} from "../core.js";
import { SHARED_PORT, createSharedService } from "../shared-service.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function mockApi() {
  const gatewayMethods = [];
  const tools = [];
  const cliRegistrations = [];
  return {
    pluginConfig: {},
    gatewayMethods,
    tools,
    cliRegistrations,
    registerGatewayMethod(name, handler, options) {
      gatewayMethods.push({ name, handler, options });
    },
    registerTool(tool) {
      tools.push(tool);
    },
    registerCli(registrar, options) {
      cliRegistrations.push({ registrar, options });
    },
    services: [],
    registerService(service) {
      this.services.push(service);
    },
    httpRoutes: [],
    registerHttpRoute(params) {
      this.httpRoutes.push(params);
    },
  };
}

test("only the administrator can set up Xero and no agent tool handles sign-in", () => {
  const api = mockApi();
  plugin.register(api);
  assert.deepEqual(
    api.gatewayMethods.slice(1).map(({ name }) => name),
    ["xero.status", "xero.oauth.contract", "xero.connection", "xero.tenants.local"],
  );
  assert.equal(api.gatewayMethods[0].name, "xero.setup");
  assert.equal(api.gatewayMethods[0].options.scope, "operator.admin");
  assert.ok(api.gatewayMethods.slice(1).every(({ options }) => options.scope === "operator.read"));
  assert.deepEqual(api.tools.map(({ name }) => name), [
    "xero_status",
    "xero_changes",
    "xero_evidence_attachments",
    "xero_evidence_audit",
  ]);
  assert.equal(api.httpRoutes.length, 1);
  assert.equal(api.httpRoutes[0].path, "/xero/oauth/callback");
  assert.equal(api.httpRoutes[0].auth, "plugin");
  assert.equal(api.cliRegistrations.length, 1);
  assert.equal(api.cliRegistrations[0].options.descriptors[0].name, "xero");
  assert.deepEqual(api.services.map(({ id }) => id), ["xero-mcp-shared"]);
});

test("Gateway handler responds through the native RPC callback contract", async () => {
  const api = mockApi();
  plugin.register(api);
  const binding = api.gatewayMethods.find(({ name }) => name === "xero.oauth.contract");
  assert.ok(binding);
  const responses = [];
  await binding.handler({ params: {}, respond: (...args) => responses.push(args) });
  assert.equal(responses.length, 1);
  assert.equal(responses[0][0], true);
  assert.equal(responses[0][1].mode, "xero-openclaw-oauth-contract");
});

test("manifest exposes one native MCP server and no dashboard writes", async () => {
  const manifest = JSON.parse(await readFile(path.join(ROOT, "openclaw.plugin.json"), "utf8"));
  assert.deepEqual(manifest.contracts.tools, [
    "xero_status",
    "xero_changes",
    "xero_evidence_attachments",
    "xero_evidence_audit",
  ]);
  assert.deepEqual(Object.keys(manifest.mcpServers), ["xero"]);
  // Shared streamable-HTTP server: one backend chain for every session, not
  // one stdio chain per session.
  assert.equal(manifest.mcpServers.xero.transport, "streamable-http");
  assert.equal(manifest.mcpServers.xero.url, `http://127.0.0.1:${SHARED_PORT}/mcp`);
  assert.equal(manifest.mcpServers.xero.command, undefined);
  // OpenClaw 9.8 has no separate list or call timeout: requestTimeoutMs covers
  // both, so it stays long for calls queued on the operation lock, and the
  // server answers tools/list from its cached catalogue. A wedged server
  // fails at initialize instead (connectionTimeoutMs, default 30 s).
  assert.ok(manifest.mcpServers.xero.connectionTimeoutMs <= 10000);
  assert.ok(manifest.mcpServers.xero.requestTimeoutMs > 120000);
  assert.equal(manifest.configSchema.properties.sharedServiceAutoStart.default, true);
  assert.equal(manifest.dashboard.dataBindings.length, 4);
  assert.deepEqual(manifest.dashboard.actionVerbs, []);
  assert.equal(manifest.configSchema.additionalProperties, false);
  assert.equal(manifest.configContracts, undefined);
});

test("evidence tools declare read-only tool policy now that they write no host files", async () => {
  const manifest = JSON.parse(await readFile(path.join(ROOT, "openclaw.plugin.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.toolMetadata), manifest.contracts.tools);
  for (const name of ["xero_changes", "xero_evidence_attachments", "xero_evidence_audit"]) {
    assert.deepEqual(manifest.toolMetadata[name], { replaySafe: true, sideEffecting: false, profiles: ["coding", "full"] });
  }
});

test("agent tool schemas accept no host path parameters", () => {
  const api = mockApi();
  plugin.register(api);
  for (const tool of api.tools) {
    const properties = Object.keys(tool.parameters.properties || {});
    assert.ok(!properties.some((name) => /path|^out$|^file$/.test(name)), `${tool.name}: ${properties}`);
    assert.equal(tool.parameters.additionalProperties, false);
  }
});

// Stand-in connector: records argv and emulates the CLI's download/audit output.
async function fakeConnector({ downloadBytes = 16, auditMissing = 3 } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "xero-plugin-test-"));
  await mkdir(path.join(root, "cli"));
  await writeFile(path.join(root, "attachment"), "A".repeat(downloadBytes));
  await writeFile(
    path.join(root, "download.json"),
    JSON.stringify({ ok: true, tenant_id: "t-1", filename: "supplier.pdf", out: "/private/out", content_type: "application/pdf" }),
  );
  const missing = Array.from({ length: auditMissing }, (_, index) => ({ object_id: `bill-${index + 1}` }));
  await writeFile(
    path.join(root, "audit.json"),
    JSON.stringify({ ok: true, mode: "evidence-audit", scanned_total: 9, missing_total: auditMissing, missing_current: missing, missing_frozen: [] }),
  );
  const script = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    'root="$(cd "$(dirname "$0")/.." && pwd)"',
    'printf "%s\\n" "$@" > "$root/argv"',
    'if [ "$1 $2 $3" = "evidence attachments download" ]; then',
    '  cp "$root/attachment" "$8"',
    '  cat "$root/download.json"',
    'elif [ "$1 $2" = "evidence audit" ]; then',
    '  cat "$root/audit.json"',
    "fi",
    "",
  ].join("\n");
  const cli = path.join(root, "cli", "xero");
  await writeFile(cli, script);
  await chmod(cli, 0o755);
  return {
    config: { connectorRoot: root },
    argv: async () => (await readFile(path.join(root, "argv"), "utf8")).trim().split("\n"),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

async function attachmentTempDirs() {
  return (await readdir(os.tmpdir())).filter((name) => name.startsWith("arcforge-xero-attachment-"));
}

test("attachment download returns bounded base64 and removes its private temp file", async () => {
  const fake = await fakeConnector({ downloadBytes: 16 });
  const before = await attachmentTempDirs();
  try {
    const result = await runEvidenceAttachments(fake.config, {
      action: "download",
      kind: "bill",
      object_id: "inv-1",
      filename: "supplier.pdf",
    });
    assert.equal(result.ok, true);
    assert.equal(result.filename, "supplier.pdf");
    assert.equal(result.content_type, "application/pdf");
    assert.equal(result.byte_count, 16);
    assert.equal(result.encoding, "base64");
    assert.equal(Buffer.from(result.content_base64, "base64").toString(), "A".repeat(16));
    assert.equal(result.out, undefined);
    assert.ok(!JSON.stringify(result).includes(os.tmpdir()));
    const argv = await fake.argv();
    assert.ok(argv.indexOf("--out") > 0);
    assert.ok(argv[argv.indexOf("--out") + 1].startsWith(path.join(os.tmpdir(), "arcforge-xero-attachment-")));
    assert.deepEqual(await attachmentTempDirs(), before);
  } finally {
    await fake.cleanup();
  }
});

test("attachment download over the inline limit fails closed without content", async () => {
  const fake = await fakeConnector({ downloadBytes: MAX_ATTACHMENT_DOWNLOAD_BYTES + 1 });
  try {
    const result = await runEvidenceAttachments(fake.config, {
      action: "download",
      kind: "bill",
      object_id: "inv-1",
      filename: "huge.pdf",
    });
    assert.equal(result.ok, false);
    assert.equal(result.byte_count, MAX_ATTACHMENT_DOWNLOAD_BYTES + 1);
    assert.equal(result.content_base64, undefined);
    assert.match(result.error, /inline limit/);
  } finally {
    await fake.cleanup();
  }
});

test("evidence tools reject caller-supplied host paths before running the CLI", async () => {
  const fake = await fakeConnector();
  try {
    const download = await runEvidenceAttachments(fake.config, {
      action: "download",
      kind: "bill",
      object_id: "inv-1",
      filename: "supplier.pdf",
      out_path: "/etc/cron.d/owned",
    });
    const audit = await runEvidenceAudit(fake.config, { out_path: "/tmp/report.json" });
    assert.equal(download.ok, false);
    assert.equal(audit.ok, false);
    assert.match(download.error, /out_path is not accepted/);
    await assert.rejects(fake.argv());
  } finally {
    await fake.cleanup();
  }
});

test("evidence audit returns its report inline with bounded record lists", async () => {
  const fake = await fakeConnector({ auditMissing: 5 });
  try {
    const result = await runEvidenceAudit(fake.config, { kinds: ["bill"], max_records: 2 });
    assert.equal(result.ok, true);
    assert.deepEqual(await fake.argv(), ["evidence", "audit", "--kinds", "bill"]);
    const report = result.payload;
    assert.equal(report.missing_total, 5);
    assert.equal(report.missing_current_count, 5);
    assert.deepEqual(report.missing_current.map(({ object_id }) => object_id), ["bill-1", "bill-2"]);
    assert.equal(report.missing_frozen_count, 0);
    assert.equal(report.max_records, 2);
    assert.equal(report.truncated, true);
  } finally {
    await fake.cleanup();
  }
});

test("connector root resolves to the bundled connector by default", () => {
  assert.equal(connectorRoot(), path.join(ROOT, "connector"));
  assert.equal(connectorRoot({ connectorRoot: "/tmp/example-xero" }), "/tmp/example-xero");
});

test("child environment strips legacy static Xero secrets", () => {
  const env = childEnvironment({
    SAFE: "yes",
    ARC_FORGE_XERO_CLIENT_ID: "public-id",
    XERO_CLIENT_SECRET: "secret",
    XERO_CLIENT_BEARER_TOKEN: "token",
  });
  assert.equal(env.SAFE, "yes");
  assert.equal(env.ARC_FORGE_XERO_CLIENT_ID, "public-id");
  assert.equal(env.XERO_CLIENT_SECRET, undefined);
  assert.equal(env.XERO_CLIENT_BEARER_TOKEN, undefined);
});

test("redaction removes secret fields and URL/query credentials", () => {
  const value = redact({
    access_token: "secret-access",
    client_secret_required: false,
    nested: {
      authorization: "Bearer secret-token",
      url: "http://localhost/callback?code=one&session=two",
    },
  });
  assert.equal(value.access_token, "[redacted]");
  assert.equal(value.client_secret_required, false);
  assert.equal(value.nested.authorization, "[redacted]");
  assert.ok(!JSON.stringify(value).includes("secret-token"));
  assert.ok(!JSON.stringify(value).includes("code=one"));
  assert.ok(!JSON.stringify(value).includes("session=two"));
});

test("read-only Gateway status executes local diagnostics without network", async () => {
  const result = await readStatus({ commandTimeoutMs: 60000 });
  assert.equal(result.mode, "xero-openclaw-status");
  assert.equal(result.networkAccess, false);
  assert.equal(result.mutation, false);
  assert.deepEqual(Object.keys(result.checks), ["doctor", "auth", "rate", "lock", "mcp", "workflows"]);
  assert.ok(!JSON.stringify(result).match(/Bearer\s+(?!\[redacted\])/i));
});

test("OAuth binding reports exact local PKCE contract without a protected secret request", async () => {
  const result = await readOauthContract({ commandTimeoutMs: 60000 });
  assert.equal(result.mode, "xero-openclaw-oauth-contract");
  assert.equal(result.networkAccess, false);
  assert.equal(result.mutation, false);
  assert.deepEqual(result.protectedSecretFlow.staticSecretInputs, []);
  assert.equal(result.protectedSecretFlow.publicClientIdIsSecret, false);
  assert.equal(result.protectedSecretFlow.openclawSecretRequestRequired, false);
  const payload = result.contract.payload;
  assert.equal(payload.oauth_flow.pkce, true);
  assert.equal(payload.oauth_flow.local_cli_captures_callback_only, true);
  assert.equal(payload.xero_app.client_secret_required, false);
  assert.ok(payload.xero_app.scopes.includes("offline_access"));
});

// --- shared service fallback -------------------------------------------------

function fakeChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.kill = (signal) => {
    child.exitCode = 0;
    child.killedWith = signal;
    child.emit("exit", null, signal);
  };
  return child;
}

function harness({ healthy = [], autoStart = true } = {}) {
  const spawned = [];
  const logs = [];
  const failures = [];
  const timers = [];
  const probes = [...healthy];
  const service = createSharedService({
    connectorRoot: "/opt/xero/connector",
    env: {},
    autoStart,
    probe: async () => (probes.length ? probes.shift() : null),
    spawnServer: () => {
      const child = fakeChild();
      spawned.push(child);
      return child;
    },
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => {},
  });
  const ctx = {
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) },
    serviceHealth: { reportFailure: (e) => failures.push(e), clearFailure: () => {} },
  };
  const tick = async () => {
    const fn = timers.shift();
    assert.ok(fn, "a check is scheduled");
    await fn();
  };
  return { service, ctx, spawned, logs, failures, timers, tick };
}

test("shared service: starts one gateway-owned server when the service is down", async () => {
  const h = harness();
  h.service.start(h.ctx);
  assert.equal(h.spawned.length, 0, "start() never blocks Gateway startup");
  await h.tick();
  assert.equal(h.spawned.length, 1);
  await h.service.stop();
  assert.equal(h.spawned[0].killedWith, "SIGTERM");
  assert.equal(h.timers.length, 0, "a deliberate stop does not schedule a restart");
});

test("shared service: leaves a healthy systemd server alone", async () => {
  const h = harness({ healthy: [{ server: "xero", status: "ok", connector_root: "/opt/xero/connector" }] });
  h.service.start(h.ctx);
  await h.tick();
  assert.equal(h.spawned.length, 0);
  assert.equal(h.failures.length, 0);
});

test("shared service: restarts a crashed fallback server", async () => {
  const h = harness();
  h.service.start(h.ctx);
  await h.tick();
  h.spawned[0].emit("exit", 1, null);
  await h.tick();
  assert.equal(h.spawned.length, 2, "crash -> re-probe -> respawn");
});

test("shared service: stands down when a healthy server takes the port after a crash", async () => {
  // First probe: nothing listening (spawn). After the crash, systemd's unit is up.
  const h = harness({ healthy: [null, { server: "xero", status: "ok" }] });
  h.service.start(h.ctx);
  await h.tick();
  assert.equal(h.spawned.length, 1);
  h.spawned[0].emit("exit", 1, null);
  await h.tick();
  assert.equal(h.spawned.length, 1, "no second owner for the port");
});

test("shared service: autoStart false reports health failure instead of spawning", async () => {
  const h = harness({ autoStart: false });
  h.service.start(h.ctx);
  await h.tick();
  assert.equal(h.spawned.length, 0);
  assert.equal(h.failures.length, 1);
  assert.match(h.failures[0].message, /arc-forge-xero-mcp\.service/);
});

test("every Xero manifest carries the one YYYY.M.PATCH release version", async () => {
  const read = async (file) => JSON.parse(await readFile(path.join(ROOT, file), "utf8")).version;
  const version = await read("package.json");
  assert.match(version, /^\d{4}\.(?:[1-9]|1[0-2])\.(?:0|[1-9]\d*)(?:-(?:beta\.)?[1-9]\d*)?$/);
  for (const file of ["openclaw.plugin.json", "plugin.json", ".codex-plugin/plugin.json", "package-lock.json"]) {
    assert.equal(await read(file), version, file);
  }
});

test("xero_changes checks its input before running the connector", async () => {
  const { runChanges } = await import("../core.js");
  assert.deepEqual(await runChanges({}, { kind: "journals" }), {
    ok: false,
    error: "kind must be one of invoices, bills, payments, contacts, credit-notes, bank-transactions.",
  });
  assert.equal((await runChanges({}, { kind: "invoices", page: 0 })).ok, false);
  assert.equal((await runChanges({}, { kind: "invoices", since: "yesterday" })).ok, false);
});

test("connection state maps auth status without token fields", () => {
  const status = (payload, ok = true) => connectionState({ ok, payload });
  assert.equal(connectionState(undefined), "unavailable");
  assert.equal(status({ ok: true }, false), "unavailable");
  assert.equal(status({ ok: false }), "needs-sign-in");
  assert.equal(status({ ok: true, identity_approved: false, tenant_count: 1 }), "needs-approval");
  assert.equal(status({ ok: true, identity_approved: true, tenant_count: 0 }), "no-organisation");
  assert.equal(status({ ok: true, identity_approved: true, tenant_count: 2 }), "choose-organisation");
  assert.equal(status({ ok: true, identity_approved: true, tenant_count: 1, active_tenant_id: "t" }), "ready");
});

test("callback closes the login tab without reflecting OAuth parameters", async (t) => {
  const api = mockApi();
  plugin.register(api);
  const directory = await mkdtemp(path.join(os.tmpdir(), "xero-return-"));
  const key = "ARC_FORGE_XERO_OAUTH_PENDING_DIR";
  const previous = process.env[key];
  t.after(async () => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    await rm(directory, { recursive: true, force: true });
  });
  process.env[key] = directory;
  await writeFile(path.join(directory, "example123.expect"), "");
  const headers = {};
  let html;
  const res = { setHeader(k, v) { headers[k] = v; }, end(value) { html = value; } };
  await api.httpRoutes[0].handler({ method: "GET", url: "/xero/oauth/callback?state=example123&code=private123" }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(headers["Cache-Control"], "no-store");
  assert.equal(headers["Referrer-Policy"], "no-referrer");
  assert.doesNotMatch(html, /example123|private123/);
  assert.match(html, /window\.close\(\)/);
  assert.match(html, /href="\/plugin\?plugin=arcforgelabs-xero&amp;id=connect"/);
  const nonce = html.match(/<script nonce="([^"]+)"/)[1];
  assert.ok(headers["Content-Security-Policy"].includes("script-src 'nonce-" + nonce + "'"));
  api.config = { gateway: { controlUi: { basePath: "/team%20ops/openclaw/" } } };
  await api.httpRoutes[0].handler({ method: "GET", url: "/xero/oauth/callback?state=example123&error=denied" }, res);
  assert.ok(html.includes('href="/team%20ops/openclaw/plugin?plugin=arcforgelabs-xero&amp;id=connect"'));
});

test("administrator setup starts one fixed worker and resumes a pending sign-in after reload", async () => {
  const { setupHandler } = await import("../setup.js");
  const { PassThrough } = await import("node:stream");
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  let launches = 0;
  const handle = setupHandler("/connector", {}, (command, args, options) => {
    assert.equal(command, "python3");
    assert.deepEqual(args, ["-E", path.join("/connector", "scripts", "xero_setup.py")]);
    assert.equal(options.stdio[2], "ignore");
    launches++;
    return child;
  });
  const call = (params) => new Promise((resolve) => {
    handle({ params, respond: (_, result) => resolve(result) });
  });
  const start = { action: "start", client: "a".repeat(32), email: "operator@example.test",
    redirect: "https://box.example.test/xero/oauth/callback", scope: "accounting.invoices" };
  assert.equal((await call({ ...start, redirect: "http://invalid" })).reason, "input");
  assert.equal((await call({ action: "upgrade", level: "admin", redirect: start.redirect })).reason, "input");
  const pending = call(start);
  assert.equal(JSON.parse(child.stdin.read()).scope, undefined);
  const url = "https://login.xero.com/identity/connect/authorize?state=test";
  child.stdout.write(JSON.stringify({ state: "waiting", url, private: "ignored" }) + "\n");
  assert.deepEqual(await pending, { state: "waiting", url });
  assert.deepEqual(await call(start), { state: "waiting" });
  assert.deepEqual(await call({ action: "check" }), { state: "waiting", url });
  assert.deepEqual(await call({ action: "status" }), { state: "waiting" });
  assert.equal(launches, 1);
  child.stdout.write(JSON.stringify({ state: "confirm", organisation: "Example", confirmation: "fresh" }) + "\n");
  assert.equal((await call({ action: "confirm", confirmation: "old" })).state, "error");
  assert.equal((await call({ action: "confirm", confirmation: "fresh" })).state, "busy");
  assert.equal(child.stdin.read().toString(), "fresh\n");
  child.stdout.write(JSON.stringify({ state: "ready", organisation: "Example", private: "ignored" }) + "\n");
  child.emit("close", 0);
  assert.deepEqual(await call({ action: "status" }), { state: "ready", organisation: "Example" });
});

test("the Xero setup page shows the exact callback and submits only operator inputs", async () => {
  const { default: ui } = await import("../dist/control-ui/xero-page.js");
  const manifest = JSON.parse(await readFile(path.join(ROOT, "openclaw.plugin.json")));
  assert.equal(manifest.id, ui.id);
  assert.equal(manifest.controlUi.entry, "dist/control-ui/xero-page.js");
  const nodes = [];
  const calls = [];
  let page, nav;
  const host = {
    ui: { registerPage(value) { page = value; }, registerNavigation(value) { nav = value; } },
    async request(method, data) {
      calls.push({ method, ...data });
      return data.action === "check" ? { state: "empty" } :
        { state: "waiting", url: "https://login.xero.com/identity/connect/authorize?state=test" };
    },
  };
  ui.activate(host);
  assert.equal(page.id, nav.page.id);
  const documentBefore = globalThis.document, locationBefore = globalThis.location;
  globalThis.document = { createElement(tag) {
    const node = { tag, append() {}, remove() {}, replaceChildren() {}, setAttribute() {} };
    nodes.push(node);
    return node;
  } };
  globalThis.location = new URL("https://box.example.test/plugin");
  let view;
  try {
    view = page.mount({ replaceChildren() {} }, { host });
    await Promise.resolve();
    const callback = "https://box.example.test/xero/oauth/callback";
    assert.equal(nodes.find(n => n.tag === "code").textContent, callback);
    const [client, email] = nodes.filter(n => n.tag === "input");
    client.value = "B".repeat(32);
    email.value = "owner@example.test";
    nodes.find(n => n.tag === "form").onsubmit({ preventDefault() {} });
    await Promise.resolve();
    assert.deepEqual(calls[1], { method: "xero.setup", action: "start", client: client.value,
      email: email.value, redirect: callback, level: "basic", autoConnect: true });
    assert.equal(nodes.at(-1).textContent, "Continue to Xero ↗");
    host.request = async (_, data) => {
      calls.push(data);
      return { state: "ready", organisation: "Example", level: "basic" };
    };
    await nodes.find(n => n.textContent === "Check connection").onclick();
    nodes.find(n => n.textContent === "Manage permissions").onclick();
    assert.ok(client.disabled && email.disabled);
    for (const n of nodes.filter(n => n.type === "radio")) n.checked = n.value === "full";
    nodes.find(n => n.tag === "form").onsubmit({ preventDefault() {} });
    await Promise.resolve();
    assert.deepEqual(calls.at(-1), { action: "upgrade", redirect: callback, level: "full", autoConnect: true });
  } finally {
    view?.dispose();
    globalThis.document = documentBefore;
    globalThis.location = locationBefore;
  }
});

test("setup refuses to enrol against a separately managed service", async () => {
  const api = mockApi();
  plugin.register(api);
  const binding = api.gatewayMethods.find(({ name }) => name === "xero.setup");
  const result = await new Promise(resolve => binding.handler({
    params: { action: "check" }, respond: (_, payload) => resolve(payload),
  }));
  assert.deepEqual(result, { state: "error", reason: "service" });
});
