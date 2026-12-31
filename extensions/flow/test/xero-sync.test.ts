import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// Runs the shipped script the way the automation runner does: an async body
// with tools as globals and the last run's state as trigger.state.
const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../automations/xero-sync.js");
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const script = new AsyncFunction("trigger", "xero_changes", "flow_organisations", "flow_write_work_items", readFileSync(file, "utf8"));

const TENANT = "tenant-a";
type Change = { id: string; sha256: string; updated_at: string; record: Record<string, unknown> };
const hex = (n: number) => n.toString(16).padStart(64, "0");
const at = (s: number) => new Date(Date.UTC(2026, 10, 13, 0, 0, s)).toISOString();
const inv = (i: number, s = i, extra: Record<string, unknown> = {}) => ({
  id: `inv-${i}`, sha256: hex(i), updated_at: at(s),
  record: { InvoiceNumber: `INV-${i}`, Status: "AUTHORISED", CurrencyCode: "AUD", Total: 110.1, ...extra },
});

/** A fake Xero that sorts by updated time and honours "since" (inclusive) and pages of `size`. */
function fakes(
  records: Record<string, Change[]>,
  opts: { size?: number; tenant?: string; orgs?: unknown[]; afterRead?: (n: number) => void } = {},
) {
  const size = opts.size ?? 2;
  const reads: { kind: string; since?: string; page: number }[] = [];
  const writes: { orgId: string; requestId: string; items: unknown[] }[] = [];
  const xero = async (input: { kind: string; since?: string; page: number }) => {
    reads.push(input);
    opts.afterRead?.(reads.length);
    const all = (records[input.kind] ?? [])
      .filter((r) => !input.since || r.updated_at >= input.since)
      .sort((a, b) => (a.updated_at < b.updated_at ? -1 : 1));
    const batch = all.slice((input.page - 1) * size, input.page * size);
    return {
      ok: true,
      payload: {
        tenant_id: opts.tenant ?? TENANT,
        records: batch,
        next_page: batch.length >= size ? input.page + 1 : null,
        newest_updated_at: batch.length ? batch[batch.length - 1]!.updated_at : null,
      },
    };
  };
  const orgs = async () => ({ organisations: opts.orgs ?? [{ orgId: "org-1", state: "ready", xeroTenantId: TENANT }] });
  const flow = async (input: { orgId: string; requestId: string; items: unknown[] }) => {
    writes.push(input);
    return { outcomes: input.items.map(() => ({ outcome: "created", id: "x" })) };
  };
  return { reads, writes, run: (state?: unknown) => script(state === undefined ? undefined : { state }, xero, orgs, flow) };
}

it("maps Xero invoices to Flow work items in whole cents, with the Xero ID and hash as the source", async () => {
  const f = fakes({ invoices: [inv(1)] });
  const result = await f.run();
  expect(f.writes[0]!.orgId).toBe("org-1");
  expect(f.writes[0]!.items).toEqual([
    { kind: "invoice", state: "authorised", displayRef: "INV-1", currency: "AUD", amountCents: 11010, source: { provider: "xero", key: "inv-1", sha256: hex(1) } },
  ]);
  expect(result.state.tenants[TENANT].invoices).toBe(at(0));
  expect(result.notify).toMatch(/1 new/);
});

it("writes only to the Flow organisation linked to the Xero organisation it read", async () => {
  const f = fakes({ invoices: [inv(1)] }, { orgs: [{ orgId: "org-1", state: "ready", xeroTenantId: "someone-else" }] });
  await expect(f.run()).rejects.toThrow(/No Flow organisation is linked/);
  expect(f.writes).toEqual([]);
});

it("keeps cursors per Xero organisation", async () => {
  const f = fakes({ bills: [inv(5)] });
  const first = await f.run({ tenants: { "tenant-b": { bills: at(50) } } });
  expect(first.state.tenants["tenant-b"]).toEqual({ bills: at(50) });
  expect(first.state.tenants[TENANT].bills).toBe(at(4));
});

it("reads every page, then reads only changes since the saved cursor on the next run", async () => {
  const f = fakes({ bills: [inv(1), inv(2), inv(3)] });
  const first = await f.run();
  expect(f.writes.flatMap((w) => w.items).length).toBeGreaterThanOrEqual(3);
  const g = fakes({ bills: [inv(1), inv(2), inv(3)] });
  await g.run(first.state);
  expect(g.reads).toContainEqual({ kind: "bills", since: at(2), page: 1 });
});

it("a record edited during a read is not skipped: the next read starts from the cursor, not a page number", async () => {
  // Xero moves an edited record to the end of the order. Offset paging would then skip a record.
  const records = { invoices: [inv(1), inv(2), inv(3), inv(4), inv(5)] };
  // After the first page is read, someone edits INV-1 in Xero.
  const f = fakes(records, { afterRead: (n) => { if (n === 2) records.invoices[0] = inv(1, 30, { Status: "PAID" }); } });
  const first = await f.run();
  const seen = new Set(f.writes.flatMap((w) => w.items.map((i) => (i as { source: { key: string } }).source.key)));
  expect([...seen].sort()).toEqual(["inv-1", "inv-2", "inv-3", "inv-4", "inv-5"]);
  expect(first.state.pending).toBeUndefined();
});

it("a failed Xero read throws, so the run fails and no cursor moves", async () => {
  const failing = async () => ({ ok: false, error: "not signed in" });
  await expect(script({ state: { tenants: {} } }, failing, async () => ({}), async () => ({}))).rejects.toThrow("not signed in");
});

it("stops inside the call budget, and the next run continues from the saved cursor", async () => {
  const many = Array.from({ length: 400 }, (_, i) => inv(i, i));
  const f = fakes({ invoices: many });
  const first = await f.run();
  expect(f.reads.length + f.writes.length + 1).toBeLessThanOrEqual(180);
  expect(first.notify).toMatch(/more next run/);
  const cursor = first.state.tenants[TENANT].invoices;
  const g = fakes({ invoices: many });
  await g.run(first.state);
  expect(g.reads[1]).toEqual({ kind: "invoices", since: cursor, page: 1 });
});

it("a full page inside one second steps through pages instead of looping", async () => {
  const same = Array.from({ length: 5 }, (_, i) => inv(i + 1, 7));
  const f = fakes({ invoices: same });
  await f.run();
  const keys = new Set(f.writes.flatMap((w) => w.items.map((i) => (i as { source: { key: string } }).source.key)));
  expect(keys.size).toBe(5);
  expect(f.reads.length).toBeLessThan(20);
});

it("request IDs come from the items, so a repeated run replays instead of writing twice", async () => {
  const a = fakes({ invoices: [inv(1)] }), b = fakes({ invoices: [inv(1)] });
  await a.run();
  await b.run();
  expect(a.writes[0]!.requestId).toBe(b.writes[0]!.requestId);
  expect(a.writes[0]!.requestId).toMatch(/^[A-Za-z0-9_-]{8,96}$/);
});

it("stops when the active Xero organisation changes during a run", async () => {
  let n = 0;
  const xero = async () => ({ ok: true, payload: { tenant_id: n++ === 0 ? TENANT : "other", records: [], next_page: null, newest_updated_at: null } });
  const orgs = async () => ({ organisations: [{ orgId: "org-1", state: "ready", xeroTenantId: TENANT }] });
  await expect(script(undefined, xero, orgs, async () => ({}))).rejects.toThrow(/organisation changed/);
});
