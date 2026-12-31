import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkSettle, describeChange, Grants, NeedsPerson } from "../src/rules/gate.js";
import { BatchRejected, Books, RequestConflict, type NewItem } from "../src/storage/books.js";
import { sha, useTempDirs } from "./support.js";

const temp = useTempDirs();
const NOW = new Date("2026-11-13T05:00:00Z");
const invoice = (hash: string, extra: Partial<NewItem> = {}): NewItem => ({
  kind: "invoice", state: "awaiting", currency: "AUD", amountCents: 11000, displayRef: "INV-7",
  source: { provider: "xero", key: "x7", sha256: hash }, ...extra,
});

/** A book with one Xero invoice and one open change from Xero (paid, new amount). */
function bookWithChange() {
  const books = Books.open(path.join(temp.make(), "books.sqlite"), { now: () => NOW });
  const id = books.writeBatch({ requestId: "sync-00000001", actor: "sync", items: [invoice(sha("v1"))] }).outcomes[0]!.id;
  books.writeBatch({ requestId: "sync-00000002", actor: "sync", items: [invoice(sha("v2"), { state: "paid", amountCents: 9900 })] });
  const sequence = books.openInbox()[0]!.sequence;
  return { books, id, sequence };
}

describe("settling a change in the book", () => {
  it("apply copies the change onto Flow's record once, with before and after in history", () => {
    const { books, id, sequence } = bookWithChange();
    const settled = books.settleChange({ requestId: "chg-00000001", actor: "operator", sequence, sha256: sha("v2"), apply: true });
    expect(settled.state).toBe("applied");
    expect(books.getWorkItem(id)).toMatchObject({ state: "paid", amountCents: 9900, revision: 2 });
    expect(books.sourceCheck({ provider: "xero", key: "x7", sha256: sha("v2") }).state).toBe("unchanged");
    expect(books.history(id).at(-1)?.change).toEqual({
      op: "apply_source_change", inbox: sequence,
      before: { state: "awaiting", amountCents: 11000, currency: "AUD", displayRef: "INV-7" },
      after: { state: "paid", amountCents: 9900, currency: "AUD", displayRef: "INV-7" },
    });
    expect(books.settleChange({ requestId: "chg-00000001", actor: "operator", sequence, sha256: sha("v2"), apply: true })).toEqual(settled);
    expect(() => books.settleChange({ requestId: "chg-00000002", actor: "operator", sequence, sha256: sha("v2"), apply: true })).toThrow(/already applied/);
    expect(books.openInbox()).toEqual([]);
    books.close();
  });

  it("dismiss keeps Flow's record; a decision on other bytes or a reused request ID is refused", () => {
    const { books, id, sequence } = bookWithChange();
    expect(() => books.settleChange({ requestId: "chg-00000003", actor: "operator", sequence, sha256: sha("v9"), apply: true })).toThrow(BatchRejected);
    books.settleChange({ requestId: "chg-00000004", actor: "operator", sequence, sha256: sha("v2"), apply: false });
    expect(books.getWorkItem(id)).toMatchObject({ state: "awaiting", amountCents: 11000, revision: 1 });
    expect(() => books.settleChange({ requestId: "chg-00000004", actor: "operator", sequence, sha256: sha("v2"), apply: true })).toThrow(RequestConflict);
    books.close();
  });
});

describe("changes for one record settle in order", () => {
  it("an older change cannot overwrite a newer one; settling the newest closes the older ones", () => {
    const { books, id, sequence: v2 } = bookWithChange();
    books.writeBatch({ requestId: "sync-00000003", actor: "sync", items: [invoice(sha("v3"), { state: "void", amountCents: 0 })] });
    const v3 = books.openInbox().at(-1)!.sequence;
    expect(() => books.settleChange({ requestId: "chg-00000010", actor: "operator", sequence: v2, sha256: sha("v2"), apply: true })).toThrow(/newer change/);
    books.settleChange({ requestId: "chg-00000011", actor: "operator", sequence: v3, sha256: sha("v3"), apply: true });
    expect(books.getWorkItem(id)).toMatchObject({ state: "void", amountCents: 0 });
    expect(books.openInbox()).toEqual([]);
    expect(books.change(v2).state).toBe("dismissed");
    expect(books.history(id).at(-1)?.change).toEqual({ op: "superseded_source_change", inbox: v2, by: v3 });
    books.close();
  });

  it("a version a person already settled is reported as settled, not as waiting", () => {
    const { books, sequence } = bookWithChange();
    books.settleChange({ requestId: "chg-00000012", actor: "operator", sequence, sha256: sha("v2"), apply: false });
    const again = books.writeBatch({ requestId: "sync-00000004", actor: "sync", items: [invoice(sha("v2"), { state: "paid", amountCents: 9900 })] });
    expect(again.outcomes[0]).toMatchObject({ outcome: "settled", inbox: sequence, state: "dismissed" });
    books.close();
  });

  it("the rules check exactly what apply writes: a field the change leaves out keeps its value", () => {
    const { books, id } = bookWithChange();
    const { displayRef: _d, currency: _c, ...bare } = invoice(sha("v3"), { state: "paid" });
    books.writeBatch({ requestId: "sync-00000006", actor: "sync", items: [bare] });
    const seq = books.openInbox().at(-1)!.sequence;
    books.settleChange({ requestId: "chg-00000013", actor: "operator", sequence: seq, sha256: sha("v3"), apply: true });
    expect(books.getWorkItem(id)).toMatchObject({ displayRef: "INV-7", currency: "AUD", state: "paid" });
    books.close();
  });

  it("source_changed rules test the record as it would be after the change", () => {
    const { books, sequence } = bookWithChange();
    const big = { name: "Big", trigger: "source_changed" as const, conditions: [{ field: "amount" as const, test: "more_than" as const, value: 1000 }], action: { kind: "skip" as const } };
    books.saveRule({ requestId: "rule-00000010", actor: "operator", rule: big });
    expect(books.decideChange(sequence).verdict).toBe("hold"); // 99.00 after the change
    books.writeBatch({ requestId: "sync-00000005", actor: "sync", items: [invoice(sha("v3"), { amountCents: 500_000 })] });
    expect(books.decideChange(books.openInbox().at(-1)!.sequence).verdict).toBe("skip"); // 5,000.00 after the change
    books.close();
  });
});

describe("the gate", () => {
  it("the starter rule holds a Xero change, and the prompt says what changes", () => {
    const { books, sequence } = bookWithChange();
    const decision = books.decideChange(sequence);
    expect(decision.verdict).toBe("hold");
    expect(describeChange(decision, true)).toEqual({
      title: "Apply a xero change to INV-7",
      description: 'INV-7: awaiting → paid. 110.00 AUD → 99.00 AUD. Rule "Changed in Xero": Xero changed a record Flow holds. Check which copy is right.',
    });
    books.close();
  });

  it("held: an agent needs a one-time grant; a person in Flow does not", () => {
    const { books, sequence } = bookWithChange();
    const decision = books.decideChange(sequence);
    const grants = new Grants();
    const key = Grants.key("org", decision.change, true);
    const take = () => grants.take(key);
    expect(() => checkSettle(decision, "agent", take)).toThrow(NeedsPerson);
    grants.add(key);
    expect(() => checkSettle(decision, "agent", take)).not.toThrow();
    expect(() => checkSettle(decision, "agent", take)).toThrow(NeedsPerson);
    expect(() => checkSettle(decision, "operator", () => false)).not.toThrow();
    books.close();
  });

  it("a grant is bound to the exact change and runs out", () => {
    let now = 0;
    const grants = new Grants(() => now);
    grants.add(Grants.key("org", { sequence: 1, sha256: sha("a") }, true));
    expect(grants.take(Grants.key("org", { sequence: 1, sha256: sha("b") }, true))).toBe(false);
    expect(grants.take(Grants.key("org", { sequence: 1, sha256: sha("a") }, false))).toBe(false);
    grants.add(Grants.key("org", { sequence: 1, sha256: sha("a") }, true));
    expect(grants.take(Grants.key("org", { sequence: 1, sha256: sha("a") }, true))).toBe(true);
    grants.add(Grants.key("org", { sequence: 2, sha256: sha("a") }, true));
    now = 16 * 60_000;
    expect(grants.take(Grants.key("org", { sequence: 2, sha256: sha("a") }, true))).toBe(false);
  });

  it("skip: no agent may apply it, even with a grant; a person may", () => {
    const { books, sequence } = bookWithChange();
    const [starter] = books.rules().filter((r) => r.name === "Changed in Xero");
    const { id, revision, position: _p, updatedAt: _u, ...body } = starter!;
    books.saveRule({ requestId: "rule-00000001", actor: "operator", id, revision, rule: { ...body, action: { kind: "skip" } } });
    const decision = books.decideChange(sequence);
    expect(decision.verdict).toBe("skip");
    expect(() => checkSettle(decision, "agent", () => true)).toThrow(/automations never act/);
    expect(() => checkSettle(decision, "operator", () => false)).not.toThrow();
    books.close();
  });
});

describe("reads for the screens", () => {
  it("counts, lists and open changes reflect the book; a settled change leaves the list", () => {
    const { books, id, sequence } = bookWithChange();
    books.writeBatch({ requestId: "sync-00000009", actor: "sync", items: [{ kind: "bill", state: "draft", amountCents: 500 }] });
    expect(books.counts()).toEqual({
      byKind: [{ kind: "bill", state: "draft", count: 1 }, { kind: "invoice", state: "awaiting", count: 1 }],
      openChanges: 1,
    });
    expect(books.listWorkItems({ kind: "invoice" }).map((i) => i.id)).toEqual([id]);
    expect(books.listWorkItems().map((i) => i.kind).sort()).toEqual(["bill", "invoice"]);
    expect(books.openChanges()).toEqual([expect.objectContaining({ verdict: "hold", change: expect.objectContaining({ sequence }) })]);
    books.settleChange({ requestId: "chg-00000009", actor: "operator", sequence, sha256: sha("v2"), apply: false });
    expect(books.openChanges()).toEqual([]);
    expect(books.counts().openChanges).toBe(0);
    books.close();
  });
});
