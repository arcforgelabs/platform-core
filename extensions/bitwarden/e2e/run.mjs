// The proof steps of run.sh (read it first). Exits 1 when a check fails.
// All test values are made up for each run; none is a real secret.
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const { WORK, OC_DIR, OC_BIN, BW_BIN, VW_URL } = process.env;
const STATE = process.env.OPENCLAW_STATE_DIR;
const SITE = "login.test", PAGE = `https://${SITE}:8443/login`, CDP = "http://127.0.0.1:18801";
const GATEWAY_PORT = 18790, MODEL_PORT = 18999, TOKEN = crypto.randomBytes(16).toString("hex");
const demo = { username: `user-${crypto.randomBytes(4).toString("hex")}`, password: crypto.randomBytes(15).toString("base64url") };
const account = { email: "proof@example.test", password: crypto.randomBytes(18).toString("base64url") };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const pids = (pid) => fs.appendFileSync(`${WORK}/pids`, `${pid}\n`);
const run = (cmd, args, { env = {}, input } = {}) => new Promise((resolve, reject) => {
  const child = execFile(cmd, args, { env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8", ...env }, maxBuffer: 1 << 22 }, (err, stdout, stderr) =>
    err ? reject(new Error(`${path.basename(cmd)} ${args[0]} failed: ${String(stderr).slice(0, 300)}`)) : resolve(String(stdout)));
  if (input !== undefined) child.stdin.end(input);
});
const until = async (what, fn, ms = 60_000) => { const end = Date.now() + ms; for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(500); } };
const portOpen = (port) => new Promise((r) => { const s = net.connect(port, "127.0.0.1", () => { s.end(); r(true); }).on("error", () => r(false)); });

// 1. The login page: an HTTPS form on a made-up host that the browser maps to loopback.
const tls = { cert: fs.readFileSync(`${WORK}/cert.pem`), key: fs.readFileSync(`${WORK}/key.pem`) };
https.createServer(tls, (req, res) => {
  if (req.method === "POST" && req.url === "/login") {
    let body = ""; req.on("data", (d) => (body += d)).on("end", () => {
      const f = new URLSearchParams(body);
      const ok = f.get("username") === demo.username && f.get("password") === demo.password;
      res.writeHead(303, { location: ok ? "/secure" : "/login?wrong" }).end();
    });
    return;
  }
  res.writeHead(200, { "content-type": "text/html" }).end(req.url === "/secure"
    ? "<h1 id=flash>Signed in</h1>"
    : `<form method=post action=/login><input id=username name=username><input id=password name=password type=password><button type=submit>Sign in</button></form>`);
}).listen(8443, "127.0.0.1");

// 2. The vault: register the test account as the Bitwarden clients do, get its API key, add the login.
async function seedVault() {
  await until("Vaultwarden", async () => (await fetch(`${VW_URL}/alive`)).ok);
  const iter = 600000, pbkdf2 = (p, s, i) => crypto.pbkdf2Sync(p, s, i, 32, "sha256");
  const expand = (prk, info) => crypto.createHmac("sha256", prk).update(Buffer.concat([Buffer.from(info), Buffer.from([1])])).digest();
  const enc = (data, k, m) => { const iv = crypto.randomBytes(16); const c = crypto.createCipheriv("aes-256-cbc", k, iv); const ct = Buffer.concat([c.update(data), c.final()]);
    return `2.${iv.toString("base64")}|${ct.toString("base64")}|${crypto.createHmac("sha256", m).update(Buffer.concat([iv, ct])).digest("base64")}`; };
  const masterKey = pbkdf2(Buffer.from(account.password), Buffer.from(account.email), iter);
  const hash = pbkdf2(masterKey, Buffer.from(account.password), 1).toString("base64");
  const userKey = crypto.randomBytes(64);
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const call = async (p, init) => { const r = await fetch(VW_URL + p, init); const t = await r.text(); if (!r.ok) throw new Error(`${p} ${r.status}`); return t; };
  const json = { "content-type": "application/json" };
  const verify = (await call("/identity/accounts/register/send-verification-email", { method: "POST", headers: json, body: JSON.stringify({ email: account.email, name: "Proof", receiveMarketingEmails: false }) })).trim().replace(/^"|"$/g, "");
  await call("/identity/accounts/register/finish", { method: "POST", headers: json, body: JSON.stringify({
    email: account.email, emailVerificationToken: verify, masterPasswordHash: hash, masterPasswordHint: null, kdf: 0, kdfIterations: iter,
    userSymmetricKey: enc(userKey, expand(masterKey, "enc"), expand(masterKey, "mac")),
    userAsymmetricKeys: { publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"), encryptedPrivateKey: enc(privateKey.export({ type: "pkcs8", format: "der" }), userKey.subarray(0, 32), userKey.subarray(32)) },
  }) });
  const tok = JSON.parse(await call("/identity/connect/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({
    grant_type: "password", username: account.email, password: hash, scope: "api offline_access", client_id: "cli", deviceType: "8", deviceIdentifier: crypto.randomUUID(), deviceName: "seed" }) }));
  const auth = { authorization: `Bearer ${tok.access_token}`, ...json };
  const userId = JSON.parse(await call("/api/accounts/profile", { headers: auth })).id;
  const apiKey = JSON.parse(await call("/api/accounts/api-key", { method: "POST", headers: auth, body: JSON.stringify({ masterPasswordHash: hash }) })).apiKey;
  account.clientId = `user.${userId}`; account.clientSecret = apiKey;
  const bwEnv = { BW_CLIENTID: account.clientId, BW_CLIENTSECRET: account.clientSecret, BW_PASSWORD: account.password, BW_NOINTERACTION: "true" };
  await run(BW_BIN, ["config", "server", VW_URL]);
  await run(BW_BIN, ["login", "--apikey"], { env: bwEnv });
  const session = (await run(BW_BIN, ["unlock", "--passwordenv", "BW_PASSWORD", "--raw"], { env: bwEnv })).trim();
  const item = { type: 1, name: "proof login", notes: null, favorite: false, fields: [], folderId: null, organizationId: null, collectionIds: null, reprompt: 0,
    login: { uris: [{ match: null, uri: PAGE }], username: demo.username, password: demo.password, totp: null } };
  await run(BW_BIN, ["create", "item", Buffer.from(JSON.stringify(item)).toString("base64")], { env: { ...bwEnv, BW_SESSION: session } });
  await run(BW_BIN, ["logout"], { env: bwEnv }); // the plugin signs in on its own
}

// 3. The stand-in model: for a proof turn it asks tool_search, then dispatch_action; any other turn gets plain text.
const modelLog = `${WORK}/model-requests.log`;
const finals = new Map(); // label -> resolve(tool result text)
http.createServer((req, res) => {
  let body = ""; req.on("data", (d) => (body += d)).on("end", () => {
    fs.appendFileSync(modelLog, body + "\n");
    const j = JSON.parse(body), last = j.messages.at(-1);
    const text = (m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));
    // OpenClaw can prepend runtime context as a separate user message.
    // Only the current proof turn carries the synthetic marker.
    const turn = j.messages.findLast((m) => m.role === "user" && /E2E-FILL (allow|deny):/.test(text(m)));
    const label = turn && text(turn).match(/E2E-FILL (allow|deny):/)[1];
    const prev = [...j.messages].reverse().find((m) => m.role === "assistant" && m.tool_calls?.length)?.tool_calls[0]?.function?.name;
    const call = (name, args) => ({ role: "assistant", content: null, tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    let delta, finish = "tool_calls";
    if (!label) { delta = { role: "assistant", content: "ok" }; finish = "stop"; }
    else if (last.role !== "tool") delta = call("tool_search", { query: "bitwarden autofill sign in" });
    else if (prev === "tool_search") delta = call("dispatch_action", { id: (text(last).match(/"id"\s*:\s*"([^"]*bitwarden_autofill)"/) ?? [])[1] ?? "bitwarden_autofill", args: { site: SITE } });
    else {
      delta = { role: "assistant", content: "done" };
      finish = "stop";
      if (label === "allow") finals.get("allow")?.(text(last));
      else if (label === "deny") finals.get("deny")?.(text(last));
    }
    const chunk = (choices, extra = {}) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: j.model, choices, ...extra })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(chunk([{ index: 0, delta, finish_reason: null }]) + chunk([{ index: 0, delta: {}, finish_reason: finish }])
      + chunk([], { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) + "data: [DONE]\n\n");
  });
}).listen(MODEL_PORT, "127.0.0.1");

// 4. The gateway: keys in its store, the role's plugin config with store SecretRefs, the stand-in model.
async function startGateway() {
  for (const [id, v] of [["BW_CLIENTID", account.clientId], ["BW_CLIENTSECRET", account.clientSecret], ["BW_PASSWORD", account.password]])
    await run(OC_BIN, ["secrets", "store", "set", id, "--kind", "secret", "--value-file", "-"], { env: { OPENCLAW_STATE_DIR: STATE }, input: v });
  const file = `${STATE}/openclaw.json`, cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  const ref = (id) => ({ source: "store", provider: "default", id });
  cfg.gateway = { mode: "local", port: GATEWAY_PORT, bind: "loopback", auth: { mode: "token", token: TOKEN } };
  cfg.models = { mode: "merge", providers: { mock: { baseUrl: `http://127.0.0.1:${MODEL_PORT}/v1`, apiKey: "sk-local", api: "openai-completions",
    models: [{ id: "stand-in", name: "Stand-in", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 120000, maxTokens: 4096 }] } } };
  cfg.agents = { defaults: { model: { primary: "mock/stand-in" } } };
  cfg.plugins.entries["skill-workshop"] = { enabled: false }; // its background review would run proof turns again
  cfg.plugins.entries["arcforgelabs-bitwarden-autofill"] = { enabled: true, config: { mode: "member", approval: "ask", cdpUrl: CDP,
    member: { command: BW_BIN, serverUrl: VW_URL, clientId: ref("BW_CLIENTID"), clientSecret: ref("BW_CLIENTSECRET"), masterPassword: ref("BW_PASSWORD") } } };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  const log = fs.openSync(`${WORK}/gateway.log`, "a");
  const gw = spawn(OC_BIN, ["gateway", "run", "--force"], { env: { ...process.env, OPENCLAW_STATE_DIR: STATE }, stdio: ["ignore", log, log], detached: true });
  pids(gw.pid);
  await until("gateway port", () => portOpen(GATEWAY_PORT), 120_000);
}

// 5. The browser: headless Chrome on loopback DevTools, open on the login page.
function startChrome() {
  const bin = [process.env.CHROME, "/opt/pw-browsers/chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => p && fs.existsSync(p));
  if (!bin) throw new Error("no Chrome or Chromium; set CHROME");
  const c = spawn(bin, ["--headless=new", "--no-sandbox", "--no-proxy-server", "--remote-debugging-port=18801", `--user-data-dir=${WORK}/chrome`,
    `--host-resolver-rules=MAP ${SITE} 127.0.0.1`, "--ignore-certificate-errors", PAGE], { stdio: "ignore", detached: true });
  pids(c.pid);
}
async function page(expression) {
  const p = await until("page", async () => (await (await fetch(`${CDP}/json/list`)).json()).find((t) => t.type === "page" && t.url.includes(SITE)));
  const ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  const out = await new Promise((r) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) r(m.result?.result?.value); };
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } })); });
  ws.close(); return out;
}
const fields = () => page(`({ path: location.pathname, username: !!document.querySelector('#username')?.value, password: !!document.querySelector('#password')?.value })`);
const bwCalls = () => (fs.existsSync(`${WORK}/bw-calls`) ? fs.readFileSync(`${WORK}/bw-calls`, "utf8").trim().split("\n").length : 0);

// 6. The person at the chat app: an admin client with the approvals capability. It sends the chat turn and answers the card.
async function connect() {
  const { GatewayClient } = await import(pathToFileURL(`${OC_DIR}/dist/plugin-sdk/gateway-runtime.js`).href);
  const cards = []; let decision = "deny";
  let ready; const hello = new Promise((r) => (ready = r));
  const client = new GatewayClient({
    url: `ws://127.0.0.1:${GATEWAY_PORT}`, token: TOKEN, clientName: "openclaw-tui", mode: "ui", clientDisplayName: "bitwarden e2e",
    caps: ["approvals"], scopes: ["operator.admin", "operator.approvals", "operator.read", "operator.write"],
    onHelloOk: () => ready(),
    onEvent: async (evt) => {
      if (evt.event !== "plugin.approval.requested") return;
      cards.push(evt.payload);
      await client.request("plugin.approval.resolve", { id: evt.payload.id, decision });
    },
  });
  client.start();
  await Promise.race([hello, sleep(90_000).then(() => { throw new Error("gateway client did not connect"); })]);
  return {
    cards,
    async turn(label, d) {
      decision = d;
      const done = new Promise((r) => finals.set(label, r));
      await client.request("chat.send", { sessionKey: `agent:main:e2e-${label}`, message: `E2E-FILL ${label}: sign in to ${SITE} with my saved login.`, idempotencyKey: `e2e-${label}-${TOKEN}` });
      return Promise.race([done, sleep(120_000).then(() => { throw new Error(`turn ${label} did not finish`); })]);
    },
    stop: () => client.stop?.(),
  };
}

// 7. The leak scan: the test login never leaves the vault and the page; the keys stay in the secret store.
function scan() {
  const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (e.isFile()) files.push(p); } }; // links point at installed code, not state
  walk(STATE); walk(process.env.TMPDIR); files.push(modelLog, `${WORK}/gateway.log`);
  const login = [demo.username, demo.password], keys = [account.clientSecret, account.password];
  const hit = { login: [], keys: [], control: 0 };
  for (const f of files) {
    const b = fs.readFileSync(f);
    if (f.startsWith(STATE) && b.includes("E2E-FILL allow")) hit.control++; // the scan can see the chat text
    if (login.some((v) => b.includes(v))) hit.login.push(path.relative(WORK, f));
    if (!/openclaw\.sqlite/.test(path.basename(f)) && keys.some((v) => b.includes(v))) hit.keys.push(path.relative(WORK, f));
  }
  const db = new DatabaseSync(`${STATE}/state/openclaw.sqlite`, { readOnly: true });
  for (const { name } of db.prepare("select name from sqlite_master where type='table'").all()) {
    if (name === "secret_store_entries") continue;
    let rows; try { rows = db.prepare(`select * from "${name}"`).all(); } catch { continue; }
    const s = JSON.stringify(rows, (k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : typeof v === "bigint" ? String(v) : v));
    if (keys.some((v) => s.includes(v))) hit.keys.push(`openclaw.sqlite:${name}`);
  }
  return { files: files.length, ...hit };
}

let gateway;
try {
  await seedVault();
  check("vault: test account, API key and login made by script", account.clientSecret);
  await startGateway();
  startChrome();
  gateway = await connect();
  await until("login page", async () => (await fields()).path === "/login");

  const allowed = await gateway.turn("allow", "allow-once");
  const card = gateway.cards[0];
  check("Approve card shows with allow-once, allow-always and deny", card?.request?.pluginId === "arcforgelabs-bitwarden-autofill"
    && ["allow-once", "allow-always", "deny"].every((d) => card.request.allowedDecisions.includes(d)), card?.request?.title);
  check("Allow once: the tool fills username and password", /\\?"status\\?":\\?"filled\\?"/.test(allowed) && /username/.test(allowed) && /password/.test(allowed));
  const f = await fields();
  check("Allow once: both fields hold a value", f.username && f.password);
  await page("document.querySelector('button[type=submit]').click(), new Promise((r) => setTimeout(r, 1500))");
  check("Allow once: the sign-in succeeds with the vault login", await until("signed in", async () => (await fields()).path === "/secure", 15_000).catch(() => false));

  await page(`location.href = ${JSON.stringify(PAGE)}`);
  await until("fresh login page", async () => { const x = await fields(); return x.path === "/login" && !x.password; });
  const before = bwCalls();
  const denied = await gateway.turn("deny", "deny");
  check("Deny: a second card shows", gateway.cards.length === 2);
  check("Deny: the tool does not run", /Denied by user/.test(denied) && !/filled/.test(denied));
  const g = await fields();
  check("Deny: the fields stay empty", !g.username && !g.password);
  check("Deny: Bitwarden is not called", bwCalls() === before, `${bwCalls() - before} calls`);

  const s = scan();
  check("Leak scan control: it finds the chat text in the gateway state", s.control > 0, `${s.control} files`);
  check(`No test login value in transcripts, model input or logs (${s.files} files)`, s.login.length === 0, s.login.join(", "));
  check("The keys are only in the gateway secret store", s.keys.length === 0, s.keys.join(", "));
} catch (e) {
  check("proof ran to the end", false, e instanceof Error ? e.message : String(e));
} finally {
  gateway?.stop();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
if (failed && fs.existsSync(`${WORK}/gateway.log`)) console.log(fs.readFileSync(`${WORK}/gateway.log`, "utf8").split("\n").filter((l) => /error|fail|bitwarden/i.test(l)).slice(-20).join("\n"));
process.exit(failed ? 1 : 0);
