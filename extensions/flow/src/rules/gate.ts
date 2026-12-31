/**
 * Gates for Flow's money changes. The rules decide (engine.ts); OpenClaw's
 * plugin approval asks the person (before_tool_call → requireApproval), bound
 * to the signed-in operator and checked by the Gateway.
 *
 * The operation checks again on its own: an agent or a script may settle a
 * held change only with a one-time grant that a person's approval created in
 * this process. A path that skips the hook (or a forged parameter) finds no
 * grant and is refused. A person in Flow's own screens (operator) is the
 * approval. Rules are gated the same way: an agent may propose a rule
 * change, and it takes effect only after a person approves those exact bytes.
 *
 * Who counts as a person: a Gateway client with operator write access that
 * calls Flow's screens (a session action). The Gateway gives no stronger
 * proof of a human than that sign-in. An agent with a shell on the Gateway
 * host is outside what any plugin gate can stop; keep such tools off agents
 * that work on the books.
 *
 * Lobster's SDK resume token is plain base64 JSON with the items inside and
 * no signature, so Flow never trusts items carried in a token: it re-reads
 * the book and binds each grant to the exact inbox entry and its hash.
 */
import { createHash } from "node:crypto";
import type { InboxEntry } from "../storage/books.js";
import { ruleSentence, type Decision, type RuleBody } from "./engine.js";

const GRANT_MS = 15 * 60_000;

/** One-time approvals, in memory only, so nothing outside this process can make one. */
export class Grants {
  private readonly grants = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) {}

  /** A grant for one decision (apply or keep) on one exact change. */
  static key(orgId: string, change: Pick<InboxEntry, "sequence" | "sha256">, apply: boolean): string {
    return `${orgId}:${apply ? "apply" : "keep"}:${change.sequence}:${change.sha256}`;
  }

  /** A grant for one exact rule save: the rule id, the revision read and the body. */
  static ruleKey(orgId: string, save: { id?: string; revision?: number; rule: unknown }): string {
    const body = canonical({ id: save.id ?? null, revision: save.revision ?? null, rule: save.rule });
    return `${orgId}:rule:${createHash("sha256").update(body).digest("hex")}`;
  }

  add(key: string): void {
    this.grants.set(key, this.now() + GRANT_MS);
  }

  /** Use a grant once. False when there is none or it expired. */
  take(key: string): boolean {
    const until = this.grants.get(key);
    this.grants.delete(key);
    return until !== undefined && until > this.now();
  }
}

/** JSON with sorted keys and no undefined values, so the hook and the operation hash the same bytes. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The change needs a person, and no approval was given. */
export class NeedsPerson extends Error {
  override name = "NeedsPerson";
}

const money = (cents: number | null | undefined, currency: string | null | undefined) =>
  cents === null || cents === undefined ? "no amount" : `${(cents / 100).toFixed(2)}${currency ? ` ${currency}` : ""}`;

/** Plain words for the approval prompt: what changes and which rules ask. No secrets or customer details beyond the record number. */
export function describeChange(decision: Decision & { change: InboxEntry }, apply: boolean): { title: string; description: string } {
  const { item, proposed, provider } = decision.change;
  const ref = item.displayRef ?? item.kind;
  const parts = [
    `${ref}: ${item.state} → ${proposed.state}`,
    `${money(item.amountCents, item.currency)} → ${money(proposed.amountCents, proposed.currency ?? item.currency)}`,
    ...decision.hits.map((h) => `Rule "${h.name}"${h.note ? `: ${h.note}` : ""}`),
  ];
  const title = apply ? `Apply a ${provider} change to ${ref}` : `Keep Flow's ${ref} and drop the ${provider} change`;
  return { title: title.slice(0, 80), description: parts.join(". ").slice(0, 512) };
}

/** Plain words for a rule change an agent proposes: the whole rule after the change, and before it. */
export function describeRule(after: RuleBody, before?: RuleBody): { title: string; description: string } {
  const title = before ? `Change the money rule "${before.name}"` : `Add the money rule "${after.name}"`;
  const parts = [`New: ${ruleSentence(after)}`];
  if (before) parts.push(`Now: ${ruleSentence(before)}`);
  parts.push("Rules decide which changes need a person.");
  return { title: title.slice(0, 80), description: parts.join(". ").slice(0, 512) };
}

/** Whether the rules let this actor settle (apply or keep) the change now. Throws NeedsPerson when not. */
export function checkSettle(
  decision: Decision & { change: InboxEntry },
  actor: string,
  takeGrant: () => boolean,
): void {
  const why = decision.hits.map((h) => `rule "${h.name}"`).join(", ");
  if (decision.verdict === "skip") {
    if (actor !== "operator") throw new NeedsPerson(`${why}: automations never act on this change. A person settles it in Flow.`);
    return;
  }
  if (decision.verdict === "proceed" || actor === "operator") return;
  if (!takeGrant()) throw new NeedsPerson(`${why}: this change needs a person's approval.`);
}

/** Only a person changes rules; an agent's rule change needs a person's approval of those exact bytes. */
export function checkRuleSave(actor: string, takeGrant: () => boolean): void {
  if (actor === "operator") return;
  if (!takeGrant()) throw new NeedsPerson("Rules decide which changes need a person, so a person approves every rule change.");
}
