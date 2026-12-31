import { mkdirSync } from "node:fs";
import { Books } from "./books.js";
import { BooksClient } from "./client.js";
import { Registry, type Organisation } from "./registry.js";

/** No organisation is connected yet, or the one asked for does not exist. */
export class NoOrganisation extends Error {}

/**
 * Flow's storage for one Gateway: the registry and one books worker per
 * organisation, started on first use and stopped with the plugin service.
 */
export class FlowStore {
  private registry: Registry | undefined;
  private readonly workers = new Map<string, Promise<BooksClient>>();
  private closed = false;

  constructor(private readonly stateDir: () => string) {}

  private open(): Registry {
    if (!this.registry) {
      mkdirSync(this.stateDir(), { recursive: true });
      this.registry = Registry.open(this.stateDir());
    }
    return this.registry;
  }

  organisations(): Organisation[] {
    return this.open().organisations();
  }

  /** Add an organisation and create its books file, then mark it ready. */
  addOrganisation(label: string, xeroTenantId?: string): Organisation {
    const registry = this.open();
    const org = registry.addOrganisation(label, xeroTenantId ?? null);
    Books.open(org.booksFile).close();
    registry.markReady(org.orgId);
    return { ...org, state: "ready" };
  }

  /** The ready organisation with this ID; with no ID, the only (or first) ready one. */
  orgFor(orgId?: string): Organisation {
    const ready = this.organisations().filter((o) => o.state === "ready");
    const org = orgId ? ready.find((o) => o.orgId === orgId) : ready[0];
    if (!org) throw new NoOrganisation(orgId ? `No organisation ${orgId}.` : "No organisation is connected yet.");
    return org;
  }

  /** The books worker for an organisation; with no ID, the only (or first) ready one. */
  books(orgId?: string): Promise<BooksClient> {
    let org: Organisation;
    try {
      org = this.orgFor(orgId);
    } catch (error) {
      return Promise.reject(error);
    }
    const cached = this.workers.get(org.orgId);
    // A worker that stopped (a crash) is replaced on the next call, so one failure does not lock the books.
    if (cached) {
      return cached.then((client) => {
        if (!client.isClosed) return client;
        const current = this.workers.get(org.orgId);
        return current && current !== cached ? current : this.start(org);
      });
    }
    return this.start(org);
  }

  private start(org: Organisation): Promise<BooksClient> {
    if (this.closed) return Promise.reject(new Error("Flow is stopping."));
    const worker = BooksClient.start(org.booksFile);
    worker.catch(() => {
      if (this.workers.get(org.orgId) === worker) this.workers.delete(org.orgId);
    });
    this.workers.set(org.orgId, worker);
    return worker;
  }

  /** Allow work again after close(), when the plugin service starts again. */
  reopen(): void {
    this.closed = false;
  }

  async close(): Promise<void> {
    this.closed = true;
    const workers = [...this.workers.values()];
    this.workers.clear();
    await Promise.all(workers.map(async (w) => (await w.catch(() => undefined))?.close()));
    this.registry?.close();
    this.registry = undefined;
  }
}
