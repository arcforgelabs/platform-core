import { Worker } from "node:worker_threads";
import type { Decision, Trigger } from "../rules/engine.js";
import type { BatchInput, BatchReceipt, InboxEntry, SavedRule, SaveRuleInput, SettleInput, SourceRef, SourceState, WorkItem, WorkItemKind } from "./books.js";
import type { BooksOp, FromWorker } from "./protocol.js";

/** An error the books worker reported; `name` keeps the worker's error class name. */
export class BooksError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

/** Main-thread handle to one organisation's books worker. */
export class BooksClient {
  private next = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  private closed = false;

  /** True once the worker has stopped, by close() or by a crash. */
  get isClosed(): boolean {
    return this.closed;
  }

  private constructor(private readonly worker: Worker) {
    worker.on("message", (message: FromWorker | { ready: true }) => {
      if ("ready" in message) return;
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      if (message.ok) call.resolve(message.value);
      else call.reject(new BooksError(message.name, message.message));
    });
    const fail = (error: unknown) => {
      for (const call of this.pending.values()) call.reject(error);
      this.pending.clear();
    };
    worker.on("error", fail);
    worker.on("exit", (code) => {
      this.closed = true;
      if (this.pending.size) fail(new Error(`Books worker stopped (exit ${code}).`));
    });
  }

  /** Start a worker for one books file and wait until it has opened the file. */
  static async start(file: string): Promise<BooksClient> {
    const worker = new Worker(new URL("./worker.js", import.meta.url), { workerData: { file } });
    await new Promise<void>((resolve, reject) => {
      const onMessage = (message: { ready?: true }) => {
        if (message.ready) {
          worker.off("error", reject);
          worker.off("message", onMessage);
          resolve();
        }
      };
      worker.on("message", onMessage);
      worker.once("error", reject);
    });
    return new BooksClient(worker);
  }

  private call<T>(op: BooksOp, input: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Books worker is closed."));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, op, input });
    });
  }

  sourceCheck(ref: SourceRef) {
    return this.call<{ state: SourceState; workItemId: string | null }>("sourceCheck", ref);
  }
  writeBatch(input: BatchInput) {
    return this.call<BatchReceipt>("writeBatch", input);
  }
  getWorkItem(id: string) {
    return this.call<WorkItem | null>("getWorkItem", { id });
  }
  history(id: string) {
    return this.call<{ at: string; actor: string; requestId: string; change: unknown }[]>("history", { id });
  }
  openInbox() {
    return this.call<{ sequence: number; provider: string; key: string; workItemId: string }[]>("openInbox", {});
  }
  rules() {
    return this.call<SavedRule[]>("rules", {});
  }
  saveRule(input: SaveRuleInput) {
    return this.call<SavedRule>("saveRule", input);
  }
  decide(input: { id: string; trigger: Trigger }) {
    return this.call<Decision & { item: WorkItem }>("decide", input);
  }
  change(sequence: number) {
    return this.call<InboxEntry>("change", { sequence });
  }
  decideChange(sequence: number) {
    return this.call<Decision & { change: InboxEntry }>("decideChange", { sequence });
  }
  settleChange(input: SettleInput) {
    return this.call<InboxEntry>("settleChange", input);
  }
  listWorkItems(input: { kind?: WorkItemKind; limit?: number }) {
    return this.call<WorkItem[]>("listWorkItems", input);
  }
  counts() {
    return this.call<{ byKind: { kind: WorkItemKind; state: string; count: number }[]; openChanges: number }>("counts", {});
  }
  openChanges(limit?: number) {
    return this.call<(Decision & { change: InboxEntry })[]>("openChanges", { limit });
  }

  /** Close the database and stop the worker. */
  async close(): Promise<void> {
    if (this.closed) return;
    const exited = new Promise<void>((resolve) => this.worker.once("exit", () => resolve()));
    this.worker.postMessage({ close: true });
    await exited;
  }
}
