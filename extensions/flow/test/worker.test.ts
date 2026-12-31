import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { sha, useTempDirs } from "./support.js";

// The worker runs from the built output, as it does in the Gateway.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
type ClientModule = typeof import("../src/storage/client.js");
let client: ClientModule;
beforeAll(async () => {
  execFileSync(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "-p", root], { stdio: "inherit" });
  client = (await import(path.join(root, "dist/storage/client.js"))) as ClientModule;
}, 60_000);

const temp = useTempDirs();

it("the books worker writes and reads off the main thread and reports errors by class", async () => {
  const books = await client.BooksClient.start(path.join(temp.make(), "books.sqlite"));
  const receipt = await books.writeBatch({
    requestId: "sync-00000100", actor: "sync",
    items: [{ kind: "invoice", state: "awaiting", source: { provider: "xero", key: "w1", sha256: sha("w") } }],
  });
  const id = receipt.outcomes[0]!.id;
  expect(await books.sourceCheck({ provider: "xero", key: "w1", sha256: sha("w") })).toEqual({ state: "unchanged", workItemId: id });
  expect((await books.getWorkItem(id))?.state).toBe("awaiting");
  await expect(books.writeBatch({ requestId: "bad", actor: "sync", items: [] })).rejects.toMatchObject({ name: "BatchRejected" });
  await books.close();
  await expect(books.getWorkItem(id)).rejects.toThrow("closed");
});

it("two workers on one file see each other's committed writes", async () => {
  const file = path.join(temp.make(), "books.sqlite");
  const [a, b] = await Promise.all([client.BooksClient.start(file), client.BooksClient.start(file)]);
  const receipts = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      (i % 2 ? a : b).writeBatch({ requestId: `para-${String(i).padStart(8, "0")}`, actor: "sync", items: [{ kind: "job", state: "open", source: { provider: "xero", key: `k${i}`, sha256: sha("p") } }] }),
    ),
  );
  expect(new Set(receipts.map((r) => r.outcomes[0]!.id)).size).toBe(20);
  expect((await a.sourceCheck({ provider: "xero", key: "k1", sha256: sha("p") })).state).toBe("unchanged");
  await Promise.all([a.close(), b.close()]);
});

it("the plugin operations write to and read from the book of record through the worker", async () => {
  const { handlers } = (await import(path.join(root, "dist/index.js"))) as typeof import("../src/index.js");
  const { FlowStore } = (await import(path.join(root, "dist/storage/store.js"))) as typeof import("../src/storage/store.js");
  const state = temp.make();
  const store = new FlowStore(() => state);
  const empty = { status: async () => ({ connected: false }), invoices: async () => [] };
  const h = handlers(empty, store);
  await expect(h["source.check"]({ source: { provider: "xero", key: "x", sha256: sha("x") } })).rejects.toThrow("No organisation");
  const org = await h["organisation.add"]({ label: "Sample Org", xeroTenantId: "tenant-1" });
  expect((await h.organisations()).organisations).toEqual([{ ...org, state: "ready" }]);
  const ref = { provider: "xero", key: "inv-1", sha256: sha("inv-1 v1") };
  expect(await h["source.check"]({ source: ref })).toEqual({ state: "missing", workItemId: null });
  const receipt = await h["work.write"](
    { requestId: "sync-00000200", items: [{ kind: "invoice", state: "awaiting", amountCents: 5000, currency: "AUD", source: ref }] },
    { source: "tool" },
  );
  const id = receipt.outcomes[0]!.id;
  const read = await h["work.get"]({ id });
  expect(read.item).toMatchObject({ id, kind: "invoice", amountCents: 5000 });
  expect(read.history[0]).toMatchObject({ actor: "agent", requestId: "sync-00000200" });
  await h["work.write"]({ requestId: "sync-00000201", items: [{ kind: "invoice", state: "paid", source: { ...ref, sha256: sha("inv-1 v2") } }] });
  expect((await h.inbox({})).open).toEqual([expect.objectContaining({ key: "inv-1", workItemId: id })]);
  expect(await h["rules.decide"]({ id })).toMatchObject({ verdict: "proceed", hits: [] });
  const rule = { name: "Over $40", conditions: [{ field: "amount", test: "more_than", value: 40 }], action: { kind: "hold" as const } };
  // An agent may not change rules on its own; a person in Flow's screens may.
  await expect(h["rule.save"]({ requestId: "rule-00000199", rule }, { source: "tool" })).rejects.toMatchObject({ name: "NeedsPerson" });
  const saved = await h["rule.save"]({ requestId: "rule-00000200", rule }, { source: "session-action" });
  expect((await h.rules({})).rules.map((r) => r.name)).toContain("Over $40");
  expect(await h["rules.decide"]({ id })).toMatchObject({ verdict: "hold", hits: [{ ruleId: saved.id }] });
  await expect(h["rule.save"]({ requestId: "rule-00000201", id: saved.id, revision: 9, rule })).rejects.toMatchObject({ name: "StaleRule" });
  await store.close();
});

it("the hook asks a person before an agent applies a held change; deny or no hook means no change", async () => {
  const { handlers, changeGate } = (await import(path.join(root, "dist/index.js"))) as typeof import("../src/index.js");
  const { FlowStore } = (await import(path.join(root, "dist/storage/store.js"))) as typeof import("../src/storage/store.js");
  const { Grants } = (await import(path.join(root, "dist/rules/gate.js"))) as typeof import("../src/rules/gate.js");
  const store = new FlowStore(() => temp.make());
  const grants = new Grants();
  let refreshes = 0;
  const h = handlers({ status: async () => ({ connected: false }), invoices: async () => [] }, store, undefined, undefined, grants, () => refreshes++);
  const gate = changeGate(store, grants);
  await h["organisation.add"]({ label: "Sample Org" });
  const ref = { provider: "xero", key: "inv-9", sha256: sha("v1") };
  const write = (requestId: string, extra: object) =>
    h["work.write"]({ requestId, items: [{ kind: "invoice" as const, state: "awaiting", amountCents: 5000, currency: "AUD", source: ref, ...extra }] });
  const id = (await write("sync-00000300", {})).outcomes[0]!.id;
  await write("sync-00000301", { state: "paid", source: { ...ref, sha256: sha("v2") } });
  const sequence = (await h.inbox({})).open[0]!.sequence;
  const call = { toolName: "flow_apply_change", params: { sequence, requestId: "chg-00000300" } };

  // A script or any path without the hook: refused, record unchanged.
  await expect(h["change.apply"](call.params, { source: "tool" })).rejects.toMatchObject({ name: "NeedsPerson" });
  // The hook asks; a deny leaves no grant.
  const asked = await gate(call);
  expect(asked?.requireApproval).toMatchObject({ title: "Apply a xero change to invoice", allowedDecisions: ["allow-once", "deny"] });
  asked!.requireApproval!.onResolution("deny");
  await expect(h["change.apply"](call.params, { source: "tool" })).rejects.toMatchObject({ name: "NeedsPerson" });
  // An approval lets this one call through, once.
  (await gate(call))!.requireApproval!.onResolution("allow-once");
  await expect(h["change.apply"](call.params, { source: "tool" })).resolves.toMatchObject({ state: "applied" });
  expect((await h["work.get"]({ id })).item).toMatchObject({ state: "paid", revision: 2 });
  expect(await gate(call)).toBeUndefined(); // settled: nothing left to ask
  expect(refreshes).toBe(3); // two writes and one applied change; refused calls send nothing
  expect((await h.changes({})).changes).toEqual([]);
  expect(await gate({ toolName: "flow_rules", params: {} })).toBeUndefined();
  await store.close();
});

it("an agent can neither keep Flow's record nor turn a rule off without a person", async () => {
  const { handlers, changeGate } = (await import(path.join(root, "dist/index.js"))) as typeof import("../src/index.js");
  const { FlowStore } = (await import(path.join(root, "dist/storage/store.js"))) as typeof import("../src/storage/store.js");
  const { Grants } = (await import(path.join(root, "dist/rules/gate.js"))) as typeof import("../src/rules/gate.js");
  const store = new FlowStore(() => temp.make());
  const grants = new Grants();
  const h = handlers({ status: async () => ({ connected: false }), invoices: async () => [] }, store, undefined, undefined, grants);
  const gate = changeGate(store, grants);
  await h["organisation.add"]({ label: "Sample Org" });
  const ref = { provider: "xero", key: "inv-5", sha256: sha("v1") };
  const write = (requestId: string, extra: object) =>
    h["work.write"]({ requestId, items: [{ kind: "invoice" as const, state: "awaiting", amountCents: 5000, currency: "AUD", source: ref, ...extra }] });
  await write("sync-00000400", {});
  await write("sync-00000401", { state: "paid", source: { ...ref, sha256: sha("v2") } });
  const sequence = (await h.inbox({})).open[0]!.sequence;

  // Keep (dismiss) is gated like apply, and an approval for one does not cover the other.
  const keep = { toolName: "flow_dismiss_change", params: { sequence, requestId: "chg-00000400" } };
  await expect(h["change.dismiss"](keep.params, { source: "tool" })).rejects.toMatchObject({ name: "NeedsPerson" });
  (await gate({ toolName: "flow_apply_change", params: { sequence, requestId: "chg-00000401" } }))!.requireApproval!.onResolution("allow-once");
  await expect(h["change.dismiss"](keep.params, { source: "tool" })).rejects.toMatchObject({ name: "NeedsPerson" });
  const asked = await gate(keep);
  expect(asked?.requireApproval?.title).toBe("Keep Flow's invoice and drop the xero change");

  // Turning the hold rule off first does not help: the rule save itself asks a person.
  const [starter] = (await h.rules({})).rules.filter((r) => r.name === "Changed in Xero");
  const { id, revision, position: _p, updatedAt: _u, ...body } = starter!;
  const off = { requestId: "rule-00000400", id, revision, rule: { ...body, enabled: false } };
  await expect(h["rule.save"](off, { source: "tool" })).rejects.toMatchObject({ name: "NeedsPerson" });
  const ask = await gate({ toolName: "flow_save_rule", params: off });
  expect(ask?.requireApproval?.title).toBe('Change the money rule "Changed in Xero"');
  // The person sees the whole rule after and before, not only its name.
  expect(ask?.requireApproval?.description).toMatch(/^New: Off, When the other system changes a record, for every kind, if source is xero, then a person decides/);
  expect(ask?.requireApproval?.description).toMatch(/Now: On, When the other system changes a record/);
  const quiet = { ...off, requestId: "rule-00000401", rule: { ...body, conditions: [{ field: "source", test: "is", value: "nobody" }] } };
  expect((await gate({ toolName: "flow_save_rule", params: quiet }))?.requireApproval?.description).toMatch(/^New: On, .*if source is nobody/);
  // An approval covers only those exact bytes.
  ask!.requireApproval!.onResolution("allow-once");
  await expect(h["rule.save"]({ ...off, rule: { ...body, enabled: false, name: "Other" } }, { source: "tool" })).rejects.toMatchObject({ name: "NeedsPerson" });
  ask!.requireApproval!.onResolution("allow-once");
  await expect(h["rule.save"](off, { source: "tool" })).resolves.toMatchObject({ enabled: false });
  await store.close();
});

it("a books worker that stopped is replaced on the next call", async () => {
  const { FlowStore } = (await import(path.join(root, "dist/storage/store.js"))) as typeof import("../src/storage/store.js");
  const dir = temp.make();
  const store = new FlowStore(() => dir);
  store.addOrganisation("Sample Org");
  const first = await store.books();
  await first.close(); // as if the worker had crashed
  const second = await store.books();
  expect(second).not.toBe(first);
  expect(await second.counts()).toMatchObject({ openChanges: 0 });
  await second.close();
  await store.close();
  // After shutdown no new worker starts, until the service starts again.
  await expect(store.books()).rejects.toThrow("Flow is stopping.");
  store.reopen();
  await expect(store.books()).resolves.toBeDefined();
  await store.close();
});
