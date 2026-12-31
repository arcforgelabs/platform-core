import path from "node:path";
import { expect, it } from "vitest";
import { BatchRejected, Books, RequestConflict, type NewItem } from "../src/storage/books.js";
import { sha, useTempDirs } from "./support.js";

const temp = useTempDirs();
const open = () => Books.open(path.join(temp.make(), "books.sqlite"), { now: () => new Date("2026-11-13T05:00:00Z") });
const count = (b: Books, table: string) => (b.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const invoice = (key: string, hash: string, extra: Partial<NewItem> = {}): NewItem => ({
  kind: "invoice", state: "awaiting", currency: "AUD", amountCents: 11000, displayRef: `INV-${key}`,
  source: { provider: "xero", key, sha256: hash }, ...extra,
});

it("same source, same hash: nothing is written again; changed bytes go to the inbox, never over the record", () => {
  const books = open();
  const first = books.writeBatch({ requestId: "sync-00000001", actor: "sync", items: [invoice("a1", sha("a"))] });
  const id = first.outcomes[0]!.id;
  expect(books.sourceCheck({ provider: "xero", key: "a1", sha256: sha("a") })).toEqual({ state: "unchanged", workItemId: id });
  const historyBefore = count(books, "history");
  const same = books.writeBatch({ requestId: "sync-00000002", actor: "sync", items: [invoice("a1", sha("a"))] });
  expect(same.outcomes).toEqual([{ outcome: "unchanged", id }]);
  expect(count(books, "history")).toBe(historyBefore);
  const changed = books.writeBatch({ requestId: "sync-00000003", actor: "sync", items: [invoice("a1", sha("b"), { amountCents: 99 })] });
  expect(changed.outcomes[0]).toMatchObject({ outcome: "held", id });
  expect(books.getWorkItem(id)?.amountCents).toBe(11000);
  expect(books.openInbox()).toEqual([{ sequence: expect.any(Number), provider: "xero", key: "a1", workItemId: id }]);
  books.close();
});

it("a bad item late in a batch rejects the whole batch before any write", () => {
  const books = open();
  const items = [invoice("b1", sha("1")), invoice("b2", sha("2")), { ...invoice("b3", sha("3")), amountCents: 10.5 }];
  expect(() => books.writeBatch({ requestId: "sync-00000010", actor: "sync", items })).toThrow(BatchRejected);
  expect(count(books, "work_items")).toBe(0);
  expect(count(books, "requests")).toBe(0);
  books.close();
});

it.each(["work_items", "sources", "history", "requests"])("a failure while writing %s leaves no half-written batch", (table) => {
  const books = open();
  books.db.exec(`CREATE TEMP TRIGGER fail_${table} BEFORE INSERT ON ${table} WHEN (SELECT count(*) FROM ${table}) >= 1 BEGIN SELECT RAISE(ABORT, 'stop'); END`);
  books.writeBatch({ requestId: "seed-00000001", actor: "sync", items: [invoice("seed", sha("s"))] });
  expect(() =>
    books.writeBatch({ requestId: "sync-00000020", actor: "sync", items: [invoice("c1", sha("1")), invoice("c2", sha("2"))] }),
  ).toThrow("stop");
  expect(books.db.isTransaction).toBe(false);
  for (const t of ["work_items", "sources", "history", "requests"]) expect(count(books, t)).toBe(1);
  books.db.exec(`DROP TRIGGER fail_${table}`);
  const retry = books.writeBatch({ requestId: "sync-00000020", actor: "sync", items: [invoice("c1", sha("1")), invoice("c2", sha("2"))] });
  expect(retry.outcomes.map((o) => o.outcome)).toEqual(["created", "created"]);
  books.close();
});

it("a replayed request returns the first receipt; a reused ID with other content is refused", () => {
  const books = open();
  const input = { requestId: "sync-00000030", actor: "sync", items: [invoice("d1", sha("d"))] };
  const first = books.writeBatch(input);
  expect(books.writeBatch(input)).toEqual(first);
  expect(count(books, "work_items")).toBe(1);
  expect(() => books.writeBatch({ ...input, items: [invoice("d2", sha("e"))] })).toThrow(RequestConflict);
  books.close();
});

it("history is append-only and keeps who made each record", () => {
  const books = open();
  const { outcomes } = books.writeBatch({ requestId: "user-00000001", actor: "owner", items: [{ kind: "job", state: "open" }] });
  expect(books.history(outcomes[0]!.id)).toEqual([
    { at: "2026-11-13T05:00:00.000Z", actor: "owner", requestId: "user-00000001", change: { op: "create", item: { kind: "job", state: "open" } } },
  ]);
  expect(() => books.db.exec("UPDATE history SET actor='someone else'")).toThrow("append-only");
  expect(() => books.db.exec("DELETE FROM history")).toThrow("append-only");
  books.close();
});

it("display numbers are optional, can repeat, and repeats are reported", () => {
  const books = open();
  books.writeBatch({ requestId: "user-00000010", actor: "owner", items: [{ kind: "job", state: "open", displayRef: "J-100" }] });
  const second = books.writeBatch({ requestId: "user-00000011", actor: "owner", items: [{ kind: "job", state: "open", displayRef: "J-100" }, { kind: "job", state: "open" }] });
  expect(second.duplicateDisplayRefs).toEqual(["J-100"]);
  expect(books.getWorkItem(second.outcomes[1]!.id)?.displayRef).toBeNull();
  books.close();
});

it("the database refuses money that is not whole cents and unknown kinds, even past the checks", () => {
  const books = open();
  const insert = (kind: string) => books.db
    .prepare("INSERT INTO work_items (id, kind, state, created_at, updated_at) VALUES (?,?,?,?,?)")
    .run("x-" + kind, kind, "open", "t", "t");
  expect(() => insert("gift")).toThrow();
  expect(() => books.db.prepare("INSERT INTO work_items (id, kind, state, amount_cents, created_at, updated_at) VALUES ('y','job','open',1.5,'t','t')").run()).toThrow();
  books.close();
});
