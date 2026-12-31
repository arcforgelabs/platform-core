import type { DatabaseSync } from "node:sqlite";

/**
 * Flow's database schemas follow the Knowledge plugin's pattern
 * (extensions/knowledge/src/storage-schema.ts in OpenClaw), written against
 * plain node:sqlite so Flow needs no private SDK subpath.
 *
 * A schema is a list of numbered steps. Each step only adds. Opening a file
 * reads the stamp, refuses a newer file, dates an unstamped file by its
 * tables, runs the missing steps under the write lock and stamps the result.
 */
export type SchemaStep = { version: number; apply: (db: DatabaseSync) => void };
export type FlowSchema = {
  store: "registry" | "books";
  steps: readonly SchemaStep[];
  /** Version implied by an unstamped file's tables; undefined means not a Flow file. */
  detect: (db: DatabaseSync) => number | undefined;
};

/** Thrown when a file is not this schema, or was written by a newer Flow. */
export class UnrecognizedSchema extends Error {}

export function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
}

function stampedVersion(db: DatabaseSync, store: string): number | undefined {
  if (!tableExists(db, "flow_schema")) return undefined;
  const row = db.prepare("SELECT version FROM flow_schema WHERE store=?").get(store) as { version: number } | undefined;
  return row?.version;
}

export function latestVersion(schema: FlowSchema): number {
  return schema.steps.at(-1)!.version;
}

/** Bring a Flow database to the latest schema version and stamp it. */
export function ensureSchema(db: DatabaseSync, schema: FlowSchema): void {
  const latest = latestVersion(schema);
  const current = stampedVersion(db, schema.store);
  if (current === latest) return;
  if (current !== undefined && current > latest) {
    throw new UnrecognizedSchema(`Flow ${schema.store} database uses a newer schema (${current} > ${latest}).`);
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    // Another connection may have upgraded the file while this one waited for the lock.
    const version = stampedVersion(db, schema.store) ?? schema.detect(db);
    if (version === undefined || version > latest) {
      throw new UnrecognizedSchema(`Not a recognized Flow ${schema.store} database.`);
    }
    for (const step of schema.steps) {
      if (step.version > version) step.apply(db);
    }
    db.exec("CREATE TABLE IF NOT EXISTS flow_schema (store TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT");
    db.prepare(
      "INSERT INTO flow_schema (store, version) VALUES (?, ?) ON CONFLICT(store) DO UPDATE SET version=excluded.version",
    ).run(schema.store, latest);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Connection settings every Flow database uses. */
export function configure(db: DatabaseSync): void {
  db.exec("PRAGMA busy_timeout=5000;");
  // SQLite can refuse the WAL switch at once with "database is locked" while another
  // connection opens the same file (the busy timeout does not always cover it), so try again briefly.
  const until = Date.now() + 5000;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode=WAL;");
      break;
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5 || Date.now() > until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  db.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;");
}
