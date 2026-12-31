import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { newRecordId } from "./ids.js";
import { configure, ensureSchema, tableExists, type FlowSchema } from "./schema.js";

/**
 * The registry (registry.sqlite) lists each connected organisation and its
 * books file. Same shape as Knowledge's store registry: if it is missing
 * while books files exist, Flow stops and asks for a restore. It never
 * builds a new empty registry over existing books.
 */

const REGISTRY_TABLES = ["organisations", "meta"];

export const registrySchema: FlowSchema = {
  store: "registry",
  steps: [
    {
      version: 1,
      apply: (db) => {
        db.exec(`
        CREATE TABLE organisations (
          org_id TEXT PRIMARY KEY,
          label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
          xero_tenant_id TEXT UNIQUE,
          books_file TEXT NOT NULL UNIQUE,
          state TEXT NOT NULL CHECK(state IN ('initializing','ready')),
          created_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`);
        db.prepare("INSERT INTO meta (key, value) VALUES ('registry_id', ?)").run(newRecordId());
      },
    },
  ],
  detect: (db) => {
    const present = REGISTRY_TABLES.filter((name) => tableExists(db, name)).length;
    return present === 0 ? 0 : undefined;
  },
};

/** The registry is missing or empty while books files exist. Restore it from backup. */
export class RegistryRecoveryRequired extends Error {}

export type Organisation = {
  orgId: string;
  label: string;
  xeroTenantId: string | null;
  booksFile: string;
  state: "initializing" | "ready";
};

/** Paths under the Gateway state folder. Backups cover the whole `flow` folder. */
export const flowPaths = (stateDir: string) => {
  const root = path.join(stateDir, "flow");
  return { root, registry: path.join(root, "registry.sqlite"), books: path.join(root, "books") };
};

export class Registry {
  private constructor(
    readonly db: DatabaseSync,
    readonly root: string,
  ) {}

  static open(stateDir: string): Registry {
    const paths = flowPaths(stateDir);
    mkdirSync(paths.books, { recursive: true });
    const booksFiles = readdirSync(paths.books).filter((name) => name.endsWith(".sqlite"));
    const db = new DatabaseSync(paths.registry);
    try {
      configure(db);
      const fresh = !tableExists(db, "organisations");
      if (fresh && booksFiles.length > 0) {
        throw new RegistryRecoveryRequired(
          "Flow's registry is missing while books files exist; restore flow/registry.sqlite from backup.",
        );
      }
      ensureSchema(db, registrySchema);
    } catch (error) {
      db.close();
      throw error;
    }
    return new Registry(db, paths.root);
  }

  close(): void {
    this.db.close();
  }

  organisations(): Organisation[] {
    return (
      this.db.prepare("SELECT org_id, label, xero_tenant_id, books_file, state FROM organisations ORDER BY created_at").all() as {
        org_id: string; label: string; xero_tenant_id: string | null; books_file: string; state: Organisation["state"];
      }[]
    ).map((r) => ({
      orgId: r.org_id,
      label: r.label,
      xeroTenantId: r.xero_tenant_id,
      booksFile: path.join(this.root, r.books_file),
      state: r.state,
    }));
  }

  /** Add an organisation. Its books file is created by the books worker, then marked ready. */
  addOrganisation(label: string, xeroTenantId: string | null = null, now = new Date()): Organisation {
    const orgId = newRecordId(now.getTime());
    const relative = path.join("books", `${orgId}.sqlite`);
    this.db
      .prepare("INSERT INTO organisations (org_id, label, xero_tenant_id, books_file, state, created_at) VALUES (?,?,?,?,'initializing',?)")
      .run(orgId, label, xeroTenantId, relative, now.toISOString());
    return { orgId, label, xeroTenantId, booksFile: path.join(this.root, relative), state: "initializing" };
  }

  markReady(orgId: string): void {
    this.db.prepare("UPDATE organisations SET state='ready' WHERE org_id=?").run(orgId);
  }
}
