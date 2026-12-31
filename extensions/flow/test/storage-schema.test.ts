import { rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { Books, booksSchema } from "../src/storage/books.js";
import { RECORD_ID, newRecordId } from "../src/storage/ids.js";
import { Registry, RegistryRecoveryRequired, flowPaths } from "../src/storage/registry.js";
import { ensureSchema, latestVersion, UnrecognizedSchema } from "../src/storage/schema.js";
import { useTempDirs } from "./support.js";

const temp = useTempDirs();

it("a new books file is created at the latest version and stamped", () => {
  const file = path.join(temp.make(), "books.sqlite");
  Books.open(file).close();
  const db = new DatabaseSync(file);
  expect(db.prepare("SELECT store, version FROM flow_schema").all()).toEqual([{ store: "books", version: latestVersion(booksSchema) }]);
  db.close();
});

it("reopening a current file changes nothing and keeps its records", () => {
  const file = path.join(temp.make(), "books.sqlite");
  const books = Books.open(file);
  const receipt = books.writeBatch({ requestId: "req-00000001", actor: "test", items: [{ kind: "job", state: "open" }] });
  books.close();
  const again = Books.open(file);
  expect(again.getWorkItem(receipt.outcomes[0]!.id)?.kind).toBe("job");
  again.close();
});

it("a file written by a newer Flow is refused and left unchanged", () => {
  const file = path.join(temp.make(), "books.sqlite");
  Books.open(file).close();
  const db = new DatabaseSync(file);
  db.prepare("UPDATE flow_schema SET version=999").run();
  db.close();
  expect(() => Books.open(file)).toThrow(UnrecognizedSchema);
  const check = new DatabaseSync(file);
  expect(check.prepare("SELECT version FROM flow_schema").get()).toEqual({ version: 999 });
  check.close();
});

it("a file that is not a Flow database is refused, not reset", () => {
  const file = path.join(temp.make(), "other.sqlite");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE work_items (x TEXT)");
  db.close();
  expect(() => Books.open(file)).toThrow(UnrecognizedSchema);
  const check = new DatabaseSync(file);
  expect(check.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([{ name: "work_items" }]);
  check.close();
});

it("schema steps run in order, only past the stamped version, in one locked change", () => {
  const db = new DatabaseSync(":memory:");
  const ran: number[] = [];
  const schema = {
    store: "books" as const,
    steps: [1, 2, 3].map((version) => ({ version, apply: () => void ran.push(version) })),
    detect: () => 0,
  };
  ensureSchema(db, { ...schema, steps: schema.steps.slice(0, 2) });
  ensureSchema(db, schema);
  expect(ran).toEqual([1, 2, 3]);
  const failing = { ...schema, steps: [...schema.steps, { version: 4, apply: () => { throw new Error("step 4 failed"); } }] };
  expect(() => ensureSchema(db, failing)).toThrow("step 4 failed");
  expect(db.prepare("SELECT version FROM flow_schema").get()).toEqual({ version: 3 });
  db.close();
});

it("record IDs are UUID v7, unique and sorted by time", () => {
  const a = newRecordId(1_700_000_000_000), b = newRecordId(1_700_000_000_001);
  expect(a).toMatch(RECORD_ID);
  expect(a < b).toBe(true);
  expect(new Set(Array.from({ length: 1000 }, () => newRecordId())).size).toBe(1000);
});

it("the registry is never rebuilt empty over existing books files", () => {
  const state = temp.make();
  const registry = Registry.open(state);
  const org = registry.addOrganisation("Sample Org");
  Books.open(org.booksFile).close();
  registry.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(flowPaths(state).registry + suffix, { force: true });
  expect(() => Registry.open(state)).toThrow(RegistryRecoveryRequired);
});

it("the registry lists organisations with their own books file", () => {
  const registry = Registry.open(temp.make());
  const a = registry.addOrganisation("Org A", "tenant-a");
  const b = registry.addOrganisation("Org B");
  registry.markReady(a.orgId);
  expect(registry.organisations().map((o) => [o.label, o.state])).toEqual([["Org A", "ready"], ["Org B", "initializing"]]);
  expect(a.booksFile).not.toBe(b.booksFile);
  expect(() => registry.addOrganisation("Org C", "tenant-a")).toThrow();
  registry.close();
});
