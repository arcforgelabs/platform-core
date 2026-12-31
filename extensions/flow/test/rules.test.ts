import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { decide, InvalidRule, readRule, type Rule, type RuleBody } from "../src/rules/engine.js";
import { BatchRejected, Books, booksSchema, RequestConflict, StaleRule, type WorkItem } from "../src/storage/books.js";
import { configure, ensureSchema } from "../src/storage/schema.js";
import { sha, useTempDirs } from "./support.js";

const temp = useTempDirs();
const NOW = new Date("2026-11-13T05:00:00Z");
const item = (extra: Partial<WorkItem> = {}): WorkItem => ({
  id: "i1", kind: "invoice", displayRef: "INV-1", state: "awaiting", currency: "AUD", amountCents: 11000,
  revision: 1, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", ...extra,
});
const rule = (id: string, action: Rule["action"], conditions: Rule["conditions"], extra: Partial<RuleBody> = {}): Rule => ({
  id, name: id, enabled: true, trigger: "item_ready", conditions, action, ...extra,
});
const zero = { field: "amount", test: "at_most", value: 0 };
const run = (rules: Rule[], it: WorkItem, trigger: "item_ready" | "source_changed" = "item_ready") =>
  decide(rules, it, trigger, { now: NOW, sourceProvider: "xero" });

describe("readRule", () => {
  it.each([
    ["unknown field", { name: "r", conditions: [{ field: "colour", test: "is", value: "x" }], action: { kind: "hold" } }],
    ["test the field does not take", { name: "r", conditions: [{ field: "amount", test: "contains", value: "1" }], action: { kind: "hold" } }],
    ["text value on money", { name: "r", conditions: [{ field: "amount", test: "more_than", value: "1" }], action: { kind: "hold" } }],
    ["no conditions", { name: "r", conditions: [], action: { kind: "hold" } }],
    ["unknown action", { name: "r", conditions: [zero], action: { kind: "delete" } }],
    ["flag with no note", { name: "r", conditions: [zero], action: { kind: "flag" } }],
    ["unknown rule key", { name: "r", conditions: [zero], action: { kind: "hold" }, script: "x" }],
    ["unknown kind", { name: "r", kinds: ["quote"], conditions: [zero], action: { kind: "hold" } }],
    ["no name", { name: " ", conditions: [zero], action: { kind: "hold" } }],
  ])("refuses a rule with %s", (_label, raw) => {
    expect(() => readRule(raw)).toThrow(InvalidRule);
  });

  it("fills defaults and trims text", () => {
    expect(readRule({ name: " Big ", conditions: [{ field: "display_ref", test: "starts_with", value: " INV " }], action: { kind: "hold" } })).toEqual({
      name: "Big", enabled: true, trigger: "item_ready", conditions: [{ field: "display_ref", test: "starts_with", value: "INV" }], action: { kind: "hold" },
    });
  });
});

describe("decide", () => {
  it("no matching rule: proceed", () => {
    expect(run([rule("zero", { kind: "hold" }, [zero])], item())).toEqual({ verdict: "proceed", hits: [], flags: [] });
  });

  it("no_charge wins over hold anywhere and over skip below it; skip above it wins", () => {
    const free = rule("free", { kind: "no_charge" }, [zero]);
    const hold = rule("hold", { kind: "hold" }, [zero]);
    const skip = rule("skip", { kind: "skip" }, [zero]);
    const $0 = item({ amountCents: 0 });
    expect(run([hold, free], $0).verdict).toBe("no_charge");
    expect(run([free, skip], $0).verdict).toBe("no_charge");
    expect(run([skip, free], $0)).toMatchObject({ verdict: "skip", hits: [{ ruleId: "skip" }] });
    expect(run([hold, skip], $0).verdict).toBe("skip");
  });

  it("flags add notes and never stop an item", () => {
    const flag = rule("ref", { kind: "flag", note: "Add the order number." }, [{ field: "display_ref", test: "is_empty" }]);
    expect(run([flag], item({ displayRef: null }))).toEqual({
      verdict: "proceed", hits: [], flags: [{ ruleId: "ref", name: "ref", action: "flag", note: "Add the order number." }],
    });
  });

  it("a rule is skipped when off, for another trigger or for another kind", () => {
    const $0 = item({ amountCents: 0 });
    expect(run([rule("r", { kind: "hold" }, [zero], { enabled: false })], $0).verdict).toBe("proceed");
    expect(run([rule("r", { kind: "hold" }, [zero], { trigger: "source_changed" })], $0).verdict).toBe("proceed");
    expect(run([rule("r", { kind: "hold" }, [zero], { kinds: ["bill"] })], $0).verdict).toBe("proceed");
    expect(run([rule("r", { kind: "hold" }, [zero], { kinds: ["bill", "invoice"] })], $0).verdict).toBe("hold");
  });

  it("every condition must match; an empty amount matches no number test", () => {
    const big = rule("big", { kind: "hold" }, [{ field: "amount", test: "more_than", value: 100 }, { field: "currency", test: "is_one_of", value: ["aud", "nzd"] }]);
    expect(run([big], item()).verdict).toBe("hold");
    expect(run([big], item({ currency: "USD" })).verdict).toBe("proceed");
    expect(run([big], item({ amountCents: null })).verdict).toBe("proceed");
  });

  it("age and source read the context, not the clock", () => {
    const old = rule("old", { kind: "hold" }, [{ field: "age_days", test: "more_than", value: 11 }]);
    expect(run([old], item()).verdict).toBe("hold");
    expect(run([old], item({ createdAt: "2026-11-05T00:00:00Z" })).verdict).toBe("proceed");
    const xero = rule("x", { kind: "hold" }, [{ field: "source", test: "is", value: "xero" }], { trigger: "source_changed" });
    expect(run([xero], item(), "source_changed").verdict).toBe("hold");
  });
});

describe("rules in the book of record", () => {
  const open = (file = path.join(temp.make(), "books.sqlite")) => Books.open(file, { now: () => NOW });
  const body = { name: "Big bill", kinds: ["bill"], conditions: [{ field: "amount", test: "more_than", value: 5000 }], action: { kind: "hold" } };

  it("a new book starts with the starter rules, once", () => {
    const file = path.join(temp.make(), "books.sqlite");
    const books = open(file);
    const names = books.rules().map((r) => r.name);
    expect(names).toEqual(["No amount", "Old item", "Changed in Xero"]);
    books.close();
    const again = open(file);
    expect(again.rules().map((r) => r.name)).toEqual(names);
    again.close();
  });

  it("a version 1 book gains the rules table and starter rules, and keeps its items", () => {
    const file = path.join(temp.make(), "books.sqlite");
    const db = new DatabaseSync(file);
    configure(db);
    ensureSchema(db, { ...booksSchema, steps: booksSchema.steps.filter((s) => s.version === 1) });
    db.prepare("INSERT INTO work_items (id, kind, state, created_at, updated_at) VALUES ('w1','job','open','x','x')").run();
    db.close();
    const books = open(file);
    expect(books.getWorkItem("w1")?.kind).toBe("job");
    expect(books.rules()).toHaveLength(3);
    books.close();
  });

  it("add, change with the read revision, refuse a stale revision, replay safely", () => {
    const books = open();
    const added = books.saveRule({ requestId: "rule-00000001", actor: "agent", rule: body });
    expect(added).toMatchObject({ name: "Big bill", revision: 1, position: 3 });
    expect(books.saveRule({ requestId: "rule-00000001", actor: "agent", rule: body })).toEqual(added);
    expect(() => books.saveRule({ requestId: "rule-00000001", actor: "agent", rule: { ...body, name: "Other" } })).toThrow(RequestConflict);
    const off = books.saveRule({ requestId: "rule-00000002", actor: "operator", id: added.id, revision: 1, rule: { ...body, enabled: false } });
    expect(off).toMatchObject({ enabled: false, revision: 2 });
    expect(() => books.saveRule({ requestId: "rule-00000003", actor: "operator", id: added.id, revision: 1, rule: body })).toThrow(StaleRule);
    expect(() => books.saveRule({ requestId: "rule-00000004", actor: "agent", rule: { ...body, action: { kind: "pay" } } })).toThrow(InvalidRule);
    const history = books.db.prepare("SELECT actor, request_id FROM rule_history WHERE rule_id=? ORDER BY sequence").all(added.id);
    expect(history).toEqual([{ actor: "agent", request_id: "rule-00000001" }, { actor: "operator", request_id: "rule-00000002" }]);
    books.close();
  });

  it("rules are never deleted and rule history never changes", () => {
    const books = open();
    expect(() => books.db.exec("DELETE FROM rules")).toThrow(/turn a rule off/);
    expect(() => books.db.exec("UPDATE rule_history SET actor='x'")).toThrow(/append-only/);
    expect(() => books.db.exec("DELETE FROM rule_history")).toThrow(/append-only/);
    expect(books.rules()).toHaveLength(3);
    books.close();
  });

  it("decide reads the stored item, its source and the stored rules", () => {
    const books = open();
    const receipt = books.writeBatch({
      requestId: "sync-00000001", actor: "sync",
      items: [{ kind: "invoice", state: "draft", amountCents: 0, currency: "AUD", source: { provider: "xero", key: "a", sha256: sha("a") } }],
    });
    const id = receipt.outcomes[0]!.id;
    expect(books.decide({ id, trigger: "item_ready" })).toMatchObject({ verdict: "hold", hits: [{ name: "No amount" }], item: { id } });
    expect(books.decide({ id, trigger: "source_changed" })).toMatchObject({ verdict: "hold", hits: [{ name: "Changed in Xero" }] });
    expect(() => books.decide({ id: "nope", trigger: "item_ready" })).toThrow(BatchRejected);
    books.close();
  });
});
