import { describe, expect, it } from "vitest";
import { handlers } from "../src/index.js";
import { FlowStore } from "../src/storage/store.js";

const noStore = new FlowStore(() => { throw new Error("not used"); });
import { listView, summarise, todayIn, viewsOf, type Invoice } from "../src/ledger.js";

const base: Invoice = {
  id: "1", number: "INV-1", contact: "Sample Customer", status: "authorised",
  total: 110, amountDue: 110, currency: "AUD", date: "2026-11-01", dueDate: "2026-11-20", updatedAt: "2026-11-01T00:00:00Z",
};
const inv = (patch: Partial<Invoice>): Invoice => ({ ...base, ...patch });
const today = "2026-11-13";

describe("viewsOf", () => {
  it("puts an approved unpaid invoice past its due date in awaiting and overdue", () => {
    expect(viewsOf(inv({ dueDate: "2026-11-12" }), today)).toEqual(["awaiting", "overdue"]);
  });
  it("is not overdue on its due date", () => {
    expect(viewsOf(inv({ dueDate: today }), today)).toEqual(["awaiting"]);
  });
  it("treats an approved invoice with nothing owed as paid", () => {
    expect(viewsOf(inv({ amountDue: 0 }), today)).toEqual(["paid"]);
  });
  it("maps draft, voided and deleted", () => {
    expect(viewsOf(inv({ status: "draft" }), today)).toEqual(["draft"]);
    expect(viewsOf(inv({ status: "voided" }), today)).toEqual(["void"]);
    expect(viewsOf(inv({ status: "deleted" }), today)).toEqual(["void"]);
  });
});

describe("summarise", () => {
  it("adds money owed and overdue in cents per currency", () => {
    const s = summarise([
      inv({ id: "a", amountDue: 10.1 }),
      inv({ id: "b", amountDue: 20.2, dueDate: "2026-11-01" }),
      inv({ id: "c", amountDue: 5, currency: "NZD" }),
      inv({ id: "d", status: "draft" }),
    ], today);
    expect(s.owed).toEqual({ AUD: 3030, NZD: 500 });
    expect(s.overdue).toEqual({ AUD: 2020 });
    expect(s.counts).toEqual({ draft: 1, awaiting: 3, overdue: 1, paid: 0, void: 0 });
  });
});

describe("listView", () => {
  it("lists overdue oldest due first and respects the limit", () => {
    const rows = listView([
      inv({ id: "a", number: "A", dueDate: "2026-11-10" }),
      inv({ id: "b", number: "B", dueDate: "2026-11-02" }),
      inv({ id: "c", number: "C", dueDate: "2026-11-05" }),
    ], "overdue", today, 2);
    expect(rows.map((r) => r.number)).toEqual(["B", "C"]);
  });
});

describe("todayIn", () => {
  it("uses the given time zone", () => {
    const now = new Date("2026-11-12T14:00:00Z");
    expect(todayIn("Australia/Adelaide", now)).toBe("2026-11-13");
    expect(todayIn("UTC", now)).toBe("2026-11-12");
  });
});

describe("handlers", () => {
  it("reports no source before one is set up", async () => {
    const h = handlers({ status: async () => ({ connected: false }), invoices: async () => [] }, noStore, () => new Date("2026-11-13T00:00:00Z"), "UTC");
    const s = await h.summary();
    expect(s.connected).toBe(false);
    expect(s.counts.awaiting).toBe(0);
    expect(s.today).toBe("2026-11-13");
  });
  it("lists a view from the source", async () => {
    const h = handlers({ status: async () => ({ connected: true }), invoices: async () => [inv({ dueDate: "2026-11-01" })] }, noStore, () => new Date("2026-11-13T00:00:00Z"), "UTC");
    expect((await h.invoices({ view: "overdue" })).invoices).toHaveLength(1);
  });
});
