/** Messages between the main thread (BooksClient) and one books worker. */
export type BooksOp = "sourceCheck" | "writeBatch" | "getWorkItem" | "history" | "openInbox" | "rules" | "saveRule" | "decide" | "change" | "decideChange" | "settleChange" | "listWorkItems" | "openChanges" | "counts";
export type ToWorker = { id: number; op: BooksOp; input: unknown };
export type FromWorker =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; name: string; message: string };
