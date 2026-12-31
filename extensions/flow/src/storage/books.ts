import { DatabaseSync } from "node:sqlite";
import { decide, readRule, starterRules, type Decision, type Rule, type RuleBody, type Trigger } from "../rules/engine.js";
import { newRecordId } from "./ids.js";
import { configure, ensureSchema, tableExists, type FlowSchema } from "./schema.js";

/**
 * One organisation's book of record (books.sqlite). Flow keeps its own copy
 * of every work item and money record; Xero is kept in sync with it.
 * All calls are synchronous and run inside the books worker thread.
 */

export const WORK_ITEM_KINDS = ["job", "invoice", "bill", "payment", "credit_note", "status_update"] as const;
export type WorkItemKind = (typeof WORK_ITEM_KINDS)[number];

const BOOKS_TABLES = ["work_items", "sources", "source_inbox", "history", "requests"];

export const booksSchema: FlowSchema = {
  store: "books",
  steps: [
    {
      version: 1,
      apply: (db) =>
        db.exec(`
        CREATE TABLE work_items (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK(kind IN ('job','invoice','bill','payment','credit_note','status_update')),
          display_ref TEXT,
          state TEXT NOT NULL CHECK(length(state) BETWEEN 1 AND 40),
          currency TEXT CHECK(currency IS NULL OR length(currency) = 3),
          amount_cents INTEGER,
          revision INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE INDEX work_items_display_ref ON work_items(display_ref) WHERE display_ref IS NOT NULL;
        CREATE TABLE sources (
          provider TEXT NOT NULL,
          key TEXT NOT NULL,
          sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
          work_item_id TEXT NOT NULL REFERENCES work_items(id),
          seen_at TEXT NOT NULL,
          PRIMARY KEY (provider, key)
        ) STRICT;
        CREATE TABLE source_inbox (
          sequence INTEGER PRIMARY KEY,
          provider TEXT NOT NULL,
          key TEXT NOT NULL,
          sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
          work_item_id TEXT NOT NULL REFERENCES work_items(id),
          proposed TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('open','applied','dismissed')),
          at TEXT NOT NULL,
          UNIQUE (provider, key, sha256)
        ) STRICT;
        CREATE TABLE history (
          sequence INTEGER PRIMARY KEY,
          work_item_id TEXT NOT NULL,
          at TEXT NOT NULL,
          actor TEXT NOT NULL,
          request_id TEXT NOT NULL,
          change TEXT NOT NULL
        ) STRICT;
        CREATE TRIGGER history_no_update BEFORE UPDATE ON history BEGIN SELECT RAISE(ABORT, 'history is append-only'); END;
        CREATE TRIGGER history_no_delete BEFORE DELETE ON history BEGIN SELECT RAISE(ABORT, 'history is append-only'); END;
        CREATE TABLE requests (
          request_id TEXT PRIMARY KEY,
          intent TEXT NOT NULL,
          receipt TEXT NOT NULL,
          at TEXT NOT NULL
        ) STRICT;`),
    },
    {
      // Fixed money rules (src/rules/engine.ts), seeded once with the starter rules.
      version: 2,
      apply: (db) => {
        db.exec(`
        CREATE TABLE rules (
          id TEXT PRIMARY KEY,
          position INTEGER NOT NULL,
          body TEXT NOT NULL CHECK(json_valid(body)),
          revision INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE rule_history (
          sequence INTEGER PRIMARY KEY,
          rule_id TEXT NOT NULL,
          at TEXT NOT NULL,
          actor TEXT NOT NULL,
          request_id TEXT NOT NULL,
          body TEXT NOT NULL
        ) STRICT;
        CREATE TRIGGER rule_history_no_update BEFORE UPDATE ON rule_history BEGIN SELECT RAISE(ABORT, 'rule history is append-only'); END;
        CREATE TRIGGER rule_history_no_delete BEFORE DELETE ON rule_history BEGIN SELECT RAISE(ABORT, 'rule history is append-only'); END;
        CREATE TRIGGER rules_no_delete BEFORE DELETE ON rules BEGIN SELECT RAISE(ABORT, 'turn a rule off instead of deleting it'); END;`);
        const at = new Date().toISOString();
        starterRules().forEach((body, position) => {
          const id = newRecordId();
          db.prepare("INSERT INTO rules (id, position, body, updated_at) VALUES (?,?,?,?)").run(id, position, JSON.stringify(body), at);
          db.prepare("INSERT INTO rule_history (rule_id, at, actor, request_id, body) VALUES (?,?,?,?,?)").run(id, at, "flow", "starter-rules", JSON.stringify(body));
        });
      },
    },
  ],
  detect: (db) => {
    const present = BOOKS_TABLES.filter((name) => tableExists(db, name)).length;
    return present === 0 ? 0 : undefined;
  },
};

export type SourceRef = { provider: string; key: string; sha256: string };
export type SourceState = "missing" | "unchanged" | "changed";

export type NewItem = {
  kind: WorkItemKind;
  state: string;
  displayRef?: string;
  currency?: string;
  amountCents?: number;
  /** Where the item came from, such as { provider: "xero", key: InvoiceID, sha256 }. */
  source?: SourceRef;
};

export type BatchInput = { requestId: string; actor: string; items: NewItem[] };
export type ItemOutcome =
  | { outcome: "created"; id: string }
  | { outcome: "unchanged"; id: string }
  | { outcome: "held"; id: string; inbox: number }
  | { outcome: "settled"; id: string; inbox: number; state: "applied" | "dismissed" };
export type BatchReceipt = { requestId: string; outcomes: ItemOutcome[]; duplicateDisplayRefs: string[] };

export type WorkItem = {
  id: string;
  kind: WorkItemKind;
  displayRef: string | null;
  state: string;
  currency: string | null;
  amountCents: number | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type InboxEntry = {
  sequence: number; provider: string; key: string; sha256: string;
  state: "open" | "applied" | "dismissed"; item: WorkItem; proposed: NewItem;
};
/** Flow's record as a change would leave it. The rules check it, and apply writes exactly it; a field the change leaves out keeps its value. */
export function afterChange(change: Pick<InboxEntry, "item" | "proposed">): WorkItem {
  const p = change.proposed;
  return {
    ...change.item,
    state: p.state,
    amountCents: p.amountCents ?? null,
    currency: p.currency ?? change.item.currency,
    displayRef: p.displayRef ?? change.item.displayRef,
  };
}
export type SettleInput = { requestId: string; actor: string; sequence: number; sha256: string; apply: boolean };
export type SaveRuleInput = { requestId: string; actor: string; id?: string; revision?: number; rule: unknown };
export type SavedRule = Rule & { position: number; revision: number; updatedAt: string };
/** The rule changed since the caller read it. Read it again and retry. */
export class StaleRule extends Error {}

/** A batch that cannot be accepted. Nothing in it was written. */
export class BatchRejected extends Error {}
/** A request ID was reused for a different batch. */
export class RequestConflict extends Error {}

const SHA256 = /^[a-f0-9]{64}$/;
const PROVIDER = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_ITEMS = 500;

function validate(input: BatchInput): void {
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(input.requestId)) throw new BatchRejected("requestId must be 8 to 96 letters, digits, - or _.");
  if (!input.actor || input.actor.length > 120) throw new BatchRejected("actor is required.");
  if (!Array.isArray(input.items) || input.items.length === 0) throw new BatchRejected("A batch needs at least one item.");
  if (input.items.length > MAX_ITEMS) throw new BatchRejected(`A batch holds at most ${MAX_ITEMS} items.`);
  const seen = new Set<string>();
  input.items.forEach((item, i) => {
    const at = `Item ${i + 1}`;
    if (!(WORK_ITEM_KINDS as readonly string[]).includes(item.kind)) throw new BatchRejected(`${at}: unknown kind.`);
    if (!item.state || item.state.length > 40) throw new BatchRejected(`${at}: state must be 1 to 40 characters.`);
    if (item.displayRef !== undefined && (item.displayRef.length === 0 || item.displayRef.length > 80)) throw new BatchRejected(`${at}: displayRef must be 1 to 80 characters.`);
    if (item.currency !== undefined && !/^[A-Z]{3}$/.test(item.currency)) throw new BatchRejected(`${at}: currency must be a three-letter code.`);
    if (item.amountCents !== undefined && !Number.isSafeInteger(item.amountCents)) throw new BatchRejected(`${at}: amountCents must be a whole number of cents.`);
    if (item.source) {
      const { provider, key, sha256 } = item.source;
      if (!PROVIDER.test(provider) || !key || key.length > 300 || /[\u0000-\u001f]/.test(key) || !SHA256.test(sha256)) throw new BatchRejected(`${at}: bad source.`);
      const id = `${provider}\u0000${key}`;
      if (seen.has(id)) throw new BatchRejected(`${at}: the same source appears twice in one batch.`);
      seen.add(id);
    }
  });
}

type Row = {
  id: string; kind: WorkItemKind; display_ref: string | null; state: string; currency: string | null;
  amount_cents: number | null; revision: number; created_at: string; updated_at: string;
};
const toItem = (r: Row): WorkItem => ({
  id: r.id, kind: r.kind, displayRef: r.display_ref, state: r.state, currency: r.currency,
  amountCents: r.amount_cents, revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at,
});

export class Books {
  readonly db: DatabaseSync;
  private readonly now: () => Date;

  private constructor(db: DatabaseSync, now: () => Date) {
    this.db = db;
    this.now = now;
  }

  /** Open (or create) a books file and bring it to the latest schema. */
  static open(file: string, options: { now?: () => Date } = {}): Books {
    const db = new DatabaseSync(file);
    try {
      configure(db);
      ensureSchema(db, booksSchema);
    } catch (error) {
      db.close();
      throw error;
    }
    return new Books(db, options.now ?? (() => new Date()));
  }

  close(): void {
    this.db.close();
  }

  /** Whether a source record is new, the same as last seen, or changed. Costs no write. */
  sourceCheck(ref: SourceRef): { state: SourceState; workItemId: string | null } {
    const row = this.db.prepare("SELECT sha256, work_item_id FROM sources WHERE provider=? AND key=?").get(ref.provider, ref.key) as
      | { sha256: string; work_item_id: string }
      | undefined;
    if (!row) return { state: "missing", workItemId: null };
    return { state: row.sha256 === ref.sha256 ? "unchanged" : "changed", workItemId: row.work_item_id };
  }

  /**
   * Write a batch of items, all or nothing. A replay of the same request ID
   * returns the first receipt. A source that is unchanged costs no write. A
   * changed source never overwrites Flow's record: it goes to the source inbox
   * for a rule or a person.
   */
  writeBatch(input: BatchInput): BatchReceipt {
    validate(input);
    const intent = JSON.stringify({ actor: input.actor, items: input.items });
    const at = this.now().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const prior = this.db.prepare("SELECT intent, receipt FROM requests WHERE request_id=?").get(input.requestId) as
        | { intent: string; receipt: string }
        | undefined;
      if (prior) {
        this.db.exec("ROLLBACK");
        if (prior.intent !== intent) throw new RequestConflict(`Request ${input.requestId} was already used for a different batch.`);
        return JSON.parse(prior.receipt) as BatchReceipt;
      }
      const outcomes: ItemOutcome[] = [];
      const refs = new Set<string>();
      for (const item of input.items) {
        const check = item.source ? this.sourceCheck(item.source) : { state: "missing" as const, workItemId: null };
        if (check.state === "unchanged") {
          outcomes.push({ outcome: "unchanged", id: check.workItemId! });
          continue;
        }
        if (check.state === "changed") {
          const result = this.db
            .prepare(
              "INSERT INTO source_inbox (provider, key, sha256, work_item_id, proposed, state, at) VALUES (?,?,?,?,?,'open',?) ON CONFLICT(provider, key, sha256) DO UPDATE SET at=at RETURNING sequence, state",
            )
            .get(item.source!.provider, item.source!.key, item.source!.sha256, check.workItemId!, JSON.stringify(item), at) as {
            sequence: number;
            state: InboxEntry["state"];
          };
          // A version a person already settled stays settled: say so, do not report it as waiting.
          outcomes.push(
            result.state === "open"
              ? { outcome: "held", id: check.workItemId!, inbox: result.sequence }
              : { outcome: "settled", id: check.workItemId!, inbox: result.sequence, state: result.state },
          );
          continue;
        }
        const id = newRecordId(Date.parse(at));
        this.db
          .prepare(
            "INSERT INTO work_items (id, kind, display_ref, state, currency, amount_cents, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
          )
          .run(id, item.kind, item.displayRef ?? null, item.state, item.currency ?? null, item.amountCents ?? null, at, at);
        if (item.source) {
          this.db
            .prepare("INSERT INTO sources (provider, key, sha256, work_item_id, seen_at) VALUES (?,?,?,?,?)")
            .run(item.source.provider, item.source.key, item.source.sha256, id, at);
        }
        this.db
          .prepare("INSERT INTO history (work_item_id, at, actor, request_id, change) VALUES (?,?,?,?,?)")
          .run(id, at, input.actor, input.requestId, JSON.stringify({ op: "create", item }));
        if (item.displayRef) refs.add(item.displayRef);
        outcomes.push({ outcome: "created", id });
      }
      const duplicateDisplayRefs = [...refs].filter(
        (ref) => (this.db.prepare("SELECT count(*) AS n FROM work_items WHERE display_ref=?").get(ref) as { n: number }).n > 1,
      );
      const receipt: BatchReceipt = { requestId: input.requestId, outcomes, duplicateDisplayRefs };
      this.db
        .prepare("INSERT INTO requests (request_id, intent, receipt, at) VALUES (?,?,?,?)")
        .run(input.requestId, intent, JSON.stringify(receipt), at);
      this.db.exec("COMMIT");
      return receipt;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getWorkItem(id: string): WorkItem | null {
    const row = this.db.prepare("SELECT * FROM work_items WHERE id=?").get(id) as Row | undefined;
    return row ? toItem(row) : null;
  }

  history(id: string): { at: string; actor: string; requestId: string; change: unknown }[] {
    return (
      this.db.prepare("SELECT at, actor, request_id, change FROM history WHERE work_item_id=? ORDER BY sequence").all(id) as {
        at: string; actor: string; request_id: string; change: string;
      }[]
    ).map((r) => ({ at: r.at, actor: r.actor, requestId: r.request_id, change: JSON.parse(r.change) }));
  }

  rules(): SavedRule[] {
    return (
      this.db.prepare("SELECT id, position, body, revision, updated_at FROM rules ORDER BY position, id").all() as {
        id: string; position: number; body: string; revision: number; updated_at: string;
      }[]
    ).map((r) => ({ ...(JSON.parse(r.body) as RuleBody), id: r.id, position: r.position, revision: r.revision, updatedAt: r.updated_at }));
  }

  /**
   * Add a rule (no id) or change one (id and the revision the caller read).
   * Every save is checked by readRule, kept in the append-only rule history,
   * and safe to retry with the same request ID. Rules are never deleted:
   * turn one off with enabled false.
   */
  saveRule(input: SaveRuleInput): SavedRule {
    if (!/^[A-Za-z0-9_-]{8,96}$/.test(input.requestId)) throw new BatchRejected("requestId must be 8 to 96 letters, digits, - or _.");
    const body = readRule(input.rule);
    const intent = JSON.stringify({ op: "rule", actor: input.actor, id: input.id ?? null, revision: input.revision ?? null, body });
    const at = this.now().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const prior = this.db.prepare("SELECT intent, receipt FROM requests WHERE request_id=?").get(input.requestId) as
        | { intent: string; receipt: string }
        | undefined;
      if (prior) {
        this.db.exec("ROLLBACK");
        if (prior.intent !== intent) throw new RequestConflict(`Request ${input.requestId} was already used for a different change.`);
        return JSON.parse(prior.receipt) as SavedRule;
      }
      let id = input.id;
      if (id) {
        const row = this.db.prepare("SELECT revision FROM rules WHERE id=?").get(id) as { revision: number } | undefined;
        if (!row) throw new BatchRejected(`No rule ${id}.`);
        if (input.revision !== row.revision) throw new StaleRule(`Rule ${id} is at revision ${row.revision}; read it again.`);
        this.db.prepare("UPDATE rules SET body=?, revision=revision+1, updated_at=? WHERE id=?").run(JSON.stringify(body), at, id);
      } else {
        const count = (this.db.prepare("SELECT count(*) AS n FROM rules").get() as { n: number }).n;
        if (count >= 100) throw new BatchRejected("A book holds at most 100 rules.");
        id = newRecordId(Date.parse(at));
        const position = (this.db.prepare("SELECT coalesce(max(position), -1) + 1 AS p FROM rules").get() as { p: number }).p;
        this.db.prepare("INSERT INTO rules (id, position, body, updated_at) VALUES (?,?,?,?)").run(id, position, JSON.stringify(body), at);
      }
      this.db
        .prepare("INSERT INTO rule_history (rule_id, at, actor, request_id, body) VALUES (?,?,?,?,?)")
        .run(id, at, input.actor, input.requestId, JSON.stringify(body));
      const saved = this.rules().find((r) => r.id === id)!;
      this.db.prepare("INSERT INTO requests (request_id, intent, receipt, at) VALUES (?,?,?,?)").run(input.requestId, intent, JSON.stringify(saved), at);
      this.db.exec("COMMIT");
      return saved;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** What the rules say about one work item now. Reads only; a gate acts on the answer. */
  decide(input: { id: string; trigger: Trigger }): Decision & { item: WorkItem } {
    const item = this.getWorkItem(input.id);
    if (!item) throw new BatchRejected(`No work item ${input.id}.`);
    const source = this.db.prepare("SELECT provider FROM sources WHERE work_item_id=? LIMIT 1").get(input.id) as { provider: string } | undefined;
    return { item, ...decide(this.rules(), item, input.trigger, { now: this.now(), sourceProvider: source?.provider ?? null }) };
  }

  /** One source inbox entry: the change the other system proposes, beside Flow's record. */
  change(sequence: number): InboxEntry {
    const row = this.db.prepare("SELECT * FROM source_inbox WHERE sequence=?").get(sequence) as
      | { sequence: number; provider: string; key: string; sha256: string; work_item_id: string; proposed: string; state: InboxEntry["state"] }
      | undefined;
    if (!row) throw new BatchRejected(`No inbox entry ${sequence}.`);
    return {
      sequence: row.sequence, provider: row.provider, key: row.key, sha256: row.sha256, state: row.state,
      item: this.getWorkItem(row.work_item_id)!, proposed: JSON.parse(row.proposed) as NewItem,
    };
  }

  /** What the source_changed rules say about one inbox entry. */
  decideChange(sequence: number): Decision & { change: InboxEntry } {
    const change = this.change(sequence);
    // Rules test the record as it would be after the change, so "amount more than" sees the new amount.
    const after = afterChange(change);
    return { change, ...decide(this.rules(), after, "source_changed", { now: this.now(), sourceProvider: change.provider }) };
  }

  /**
   * Settle an open inbox entry. apply copies the source's state, amount,
   * currency and number onto Flow's record (one new revision, history keeps
   * before and after) and records the new source hash; dismiss keeps Flow's
   * copy. Either way the entry closes. Gates run before this: see src/rules/gate.ts.
   */
  settleChange(input: SettleInput): InboxEntry {
    if (!/^[A-Za-z0-9_-]{8,96}$/.test(input.requestId)) throw new BatchRejected("requestId must be 8 to 96 letters, digits, - or _.");
    const intent = JSON.stringify({ op: input.apply ? "apply" : "dismiss", actor: input.actor, sequence: input.sequence, sha256: input.sha256 });
    const at = this.now().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const prior = this.db.prepare("SELECT intent, receipt FROM requests WHERE request_id=?").get(input.requestId) as
        | { intent: string; receipt: string }
        | undefined;
      if (prior) {
        this.db.exec("ROLLBACK");
        if (prior.intent !== intent) throw new RequestConflict(`Request ${input.requestId} was already used for a different change.`);
        return JSON.parse(prior.receipt) as InboxEntry;
      }
      const entry = this.change(input.sequence);
      if (entry.state !== "open") throw new BatchRejected(`Inbox entry ${input.sequence} is already ${entry.state}.`);
      // The caller decided on these exact bytes; a newer change needs its own decision.
      if (entry.sha256 !== input.sha256) throw new BatchRejected(`Inbox entry ${input.sequence} is not the change that was checked.`);
      // Changes for one record settle newest first, so an older version never overwrites a newer one.
      const newer = this.db
        .prepare("SELECT sequence FROM source_inbox WHERE provider=? AND key=? AND state='open' AND sequence>? ORDER BY sequence DESC LIMIT 1")
        .get(entry.provider, entry.key, entry.sequence) as { sequence: number } | undefined;
      if (newer) throw new BatchRejected(`A newer change for this record waits (inbox entry ${newer.sequence}). Settle that one.`);
      if (input.apply) {
        const a = afterChange(entry);
        const after = { state: a.state, amountCents: a.amountCents, currency: a.currency, displayRef: a.displayRef };
        const before = { state: entry.item.state, amountCents: entry.item.amountCents, currency: entry.item.currency, displayRef: entry.item.displayRef };
        this.db
          .prepare("UPDATE work_items SET state=?, amount_cents=?, currency=?, display_ref=?, revision=revision+1, updated_at=? WHERE id=?")
          .run(after.state, after.amountCents, after.currency, after.displayRef, at, entry.item.id);
        this.db.prepare("UPDATE sources SET sha256=?, seen_at=? WHERE provider=? AND key=?").run(entry.sha256, at, entry.provider, entry.key);
        this.db
          .prepare("INSERT INTO history (work_item_id, at, actor, request_id, change) VALUES (?,?,?,?,?)")
          .run(entry.item.id, at, input.actor, input.requestId, JSON.stringify({ op: "apply_source_change", inbox: entry.sequence, before, after }));
      } else {
        this.db
          .prepare("INSERT INTO history (work_item_id, at, actor, request_id, change) VALUES (?,?,?,?,?)")
          .run(entry.item.id, at, input.actor, input.requestId, JSON.stringify({ op: "dismiss_source_change", inbox: entry.sequence }));
      }
      this.db.prepare("UPDATE source_inbox SET state=? WHERE sequence=?").run(input.apply ? "applied" : "dismissed", entry.sequence);
      // Older open versions of the same record are out of date now: close them, and say why in history.
      const older = this.db
        .prepare("SELECT sequence FROM source_inbox WHERE provider=? AND key=? AND state='open' AND sequence<?")
        .all(entry.provider, entry.key, entry.sequence) as { sequence: number }[];
      for (const o of older) {
        this.db.prepare("UPDATE source_inbox SET state='dismissed' WHERE sequence=?").run(o.sequence);
        this.db
          .prepare("INSERT INTO history (work_item_id, at, actor, request_id, change) VALUES (?,?,?,?,?)")
          .run(entry.item.id, at, input.actor, input.requestId, JSON.stringify({ op: "superseded_source_change", inbox: o.sequence, by: entry.sequence }));
      }
      const settled = this.change(entry.sequence);
      this.db.prepare("INSERT INTO requests (request_id, intent, receipt, at) VALUES (?,?,?,?)").run(input.requestId, intent, JSON.stringify(settled), at);
      this.db.exec("COMMIT");
      return settled;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Work items by kind and state, and how many changes wait for a decision. */
  counts(): { byKind: { kind: WorkItemKind; state: string; count: number }[]; openChanges: number } {
    const byKind = this.db.prepare("SELECT kind, state, count(*) AS count FROM work_items GROUP BY kind, state ORDER BY kind, state").all() as {
      kind: WorkItemKind; state: string; count: number;
    }[];
    const open = (this.db.prepare("SELECT count(*) AS n FROM source_inbox WHERE state='open'").get() as { n: number }).n;
    return { byKind: byKind.map((r) => ({ ...r })), openChanges: open };
  }

  /** Newest work items first, optionally of one kind. */
  listWorkItems(input: { kind?: WorkItemKind; limit?: number } = {}): WorkItem[] {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const rows = input.kind
      ? this.db.prepare("SELECT * FROM work_items WHERE kind=? ORDER BY updated_at DESC, id DESC LIMIT ?").all(input.kind, limit)
      : this.db.prepare("SELECT * FROM work_items ORDER BY updated_at DESC, id DESC LIMIT ?").all(limit);
    return (rows as Row[]).map(toItem);
  }

  /** Open changes, oldest first, each with what the rules say. */
  openChanges(limit = 50): (Decision & { change: InboxEntry })[] {
    const rows = this.db.prepare("SELECT sequence FROM source_inbox WHERE state='open' ORDER BY sequence LIMIT ?").all(Math.min(Math.max(limit, 1), 200)) as { sequence: number }[];
    return rows.map((r) => this.decideChange(r.sequence));
  }

  openInbox(): { sequence: number; provider: string; key: string; workItemId: string }[] {
    return (
      this.db.prepare("SELECT sequence, provider, key, work_item_id FROM source_inbox WHERE state='open' ORDER BY sequence").all() as {
        sequence: number; provider: string; key: string; work_item_id: string;
      }[]
    ).map((r) => ({ sequence: r.sequence, provider: r.provider, key: r.key, workItemId: r.work_item_id }));
  }
}
