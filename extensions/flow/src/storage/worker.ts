// Worker-thread entry. All of one organisation's SQLite work runs here, so it
// never blocks the Gateway's main thread (the Knowledge pattern).
import { parentPort, workerData } from "node:worker_threads";
import type { Trigger } from "../rules/engine.js";
import { Books, type BatchInput, type SaveRuleInput, type SettleInput, type SourceRef, type WorkItemKind } from "./books.js";
import type { BooksOp, FromWorker, ToWorker } from "./protocol.js";

const { file } = workerData as { file: string };
const books = Books.open(file);

// The only operations the main thread may request.
const operations: Record<BooksOp, (input: never) => unknown> = {
  sourceCheck: (input: SourceRef) => books.sourceCheck(input),
  writeBatch: (input: BatchInput) => books.writeBatch(input),
  getWorkItem: (input: { id: string }) => books.getWorkItem(input.id),
  history: (input: { id: string }) => books.history(input.id),
  openInbox: () => books.openInbox(),
  rules: () => books.rules(),
  saveRule: (input: SaveRuleInput) => books.saveRule(input),
  decide: (input: { id: string; trigger: Trigger }) => books.decide(input),
  change: (input: { sequence: number }) => books.change(input.sequence),
  decideChange: (input: { sequence: number }) => books.decideChange(input.sequence),
  settleChange: (input: SettleInput) => books.settleChange(input),
  listWorkItems: (input: { kind?: WorkItemKind; limit?: number }) => books.listWorkItems(input),
  openChanges: (input: { limit?: number }) => books.openChanges(input.limit),
  counts: () => books.counts(),
};

parentPort!.on("message", (message: ToWorker | { close: true }) => {
  if ("close" in message) {
    books.close();
    parentPort!.close();
    return;
  }
  let reply: FromWorker;
  try {
    const run = operations[message.op];
    if (!run) throw new Error(`Unknown books operation: ${message.op}`);
    reply = { id: message.id, ok: true, value: run(message.input as never) };
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    reply = { id: message.id, ok: false, name: e.name === "Error" ? e.constructor.name : e.name, message: e.message };
  }
  parentPort!.postMessage(reply);
});
parentPort!.postMessage({ ready: true });
