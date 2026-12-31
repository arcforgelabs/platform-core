/**
 * Flow's fixed money rules: When, If, Then, stored as data and checked by pure
 * functions. Same shape as live Flow's invoice rules (server/core/invoice-rules.js),
 * read over work items. The engine has no timer, no queue and no approvals:
 * an OpenClaw automation or a tool call asks it, and a Lobster or plugin
 * approval gates whatever it holds. Ledgers need the same answer every time,
 * so no model takes part here.
 *
 *   When  item_ready: a work item is ready for its next step (draft, send, pay).
 *         source_changed: the other system changed a record Flow already holds.
 *   If    every condition matches: a field of the item, a test and a value.
 *   Then  hold: a person decides; skip: automations never act on it;
 *         flag: it goes on, with a note that says what to fix;
 *         no_charge: Flow keeps it and never bills it.
 */
import type { WorkItem, WorkItemKind } from "../storage/books.js";

export const TRIGGERS = ["item_ready", "source_changed"] as const;
export type Trigger = (typeof TRIGGERS)[number];
export const ACTIONS = ["hold", "skip", "flag", "no_charge"] as const;
export type ActionKind = (typeof ACTIONS)[number];

type FieldKind = "number" | "money" | "choice" | "text";
export type RuleContext = { now: Date; sourceProvider?: string | null };
type Field = { label: string; kind: FieldKind; read: (item: WorkItem, context: RuleContext) => string | number | null };

const DAY_MS = 86_400_000;
const norm = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** Each field: what it reads from a work item and its kind. Add fields here; tests follow the kind. */
export const FIELDS: Readonly<Record<string, Field>> = Object.freeze({
  kind: { label: "Kind", kind: "choice", read: (i) => i.kind },
  state: { label: "State", kind: "choice", read: (i) => i.state },
  amount: { label: "Amount", kind: "money", read: (i) => (i.amountCents === null ? null : i.amountCents / 100) },
  currency: { label: "Currency", kind: "choice", read: (i) => i.currency },
  age_days: { label: "Age (days)", kind: "number", read: (i, c) => Math.floor((c.now.getTime() - Date.parse(i.createdAt)) / DAY_MS) },
  display_ref: { label: "Number", kind: "text", read: (i) => i.displayRef },
  source: { label: "Source", kind: "choice", read: (_i, c) => c.sourceProvider ?? null },
});

export const TESTS: Readonly<Record<FieldKind, readonly string[]>> = Object.freeze({
  number: ["more_than", "at_most", "is", "is_not", "is_empty"],
  money: ["more_than", "at_most", "is", "is_not", "is_empty"],
  choice: ["is", "is_not", "is_one_of", "is_not_one_of", "is_empty"],
  text: ["is", "is_not", "is_one_of", "is_not_one_of", "contains", "does_not_contain", "starts_with", "is_empty", "is_not_empty"],
});
const NO_VALUE = new Set(["is_empty", "is_not_empty"]);

export type Condition = { field: string; test: string; value?: string | number | string[] };
export type Action = { kind: ActionKind; note?: string };
export type RuleBody = {
  name: string;
  enabled: boolean;
  trigger: Trigger;
  /** Leave out to match every kind of work item. */
  kinds?: WorkItemKind[];
  conditions: Condition[];
  action: Action;
};
export type Rule = RuleBody & { id: string };

/** A rule that cannot be saved. The message says what to fix. */
export class InvalidRule extends Error {}

const MAX_CONDITIONS = 10;
const MAX_NOTE = 200;
const KINDS: readonly WorkItemKind[] = ["job", "invoice", "bill", "payment", "credit_note", "status_update"];

function readCondition(raw: unknown, index: number): Condition {
  const at = `Condition ${index + 1}`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InvalidRule(`${at} must be an object.`);
  const { field: name, test, value } = raw as Record<string, unknown>;
  const field = typeof name === "string" && Object.hasOwn(FIELDS, name) ? FIELDS[name] : undefined;
  if (!field) throw new InvalidRule(`${at}: unknown field ${String(name)}.`);
  const allowed = TESTS[field.kind];
  if (typeof test !== "string" || !allowed.includes(test)) throw new InvalidRule(`${at}: ${field.label} takes ${allowed.join(", ")}.`);
  if (NO_VALUE.has(test)) return { field: name as string, test };
  if (field.kind === "number" || field.kind === "money") {
    if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1e9) throw new InvalidRule(`${at}: the value must be a number.`);
    return { field: name as string, test, value };
  }
  if (test === "is_one_of" || test === "is_not_one_of") {
    if (!Array.isArray(value) || !value.length || value.length > 50 || value.some((v) => typeof v !== "string" || !v.trim() || v.length > 200)) {
      throw new InvalidRule(`${at}: pick 1 to 50 values.`);
    }
    return { field: name as string, test, value: value.map((v: string) => v.trim()) };
  }
  if (typeof value !== "string" || !value.trim() || value.length > 200) throw new InvalidRule(`${at}: the value must be short text.`);
  return { field: name as string, test, value: value.trim() };
}

/** Check a rule from a person, an agent or a file. Returns the clean rule or throws InvalidRule. */
export function readRule(raw: unknown): RuleBody {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InvalidRule("The rule must be an object.");
  const r = raw as Record<string, unknown>;
  const unknown = Object.keys(r).find((k) => !["name", "enabled", "trigger", "kinds", "conditions", "action"].includes(k));
  if (unknown) throw new InvalidRule(`Unknown rule field: ${unknown}.`);
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!name || name.length > 120) throw new InvalidRule("The rule needs a name of 120 characters at most.");
  const enabled = r.enabled ?? true;
  if (typeof enabled !== "boolean") throw new InvalidRule("enabled must be true or false.");
  const trigger = r.trigger ?? "item_ready";
  if (!(TRIGGERS as readonly unknown[]).includes(trigger)) throw new InvalidRule(`When must be one of ${TRIGGERS.join(", ")}.`);
  let kinds: WorkItemKind[] | undefined;
  if (r.kinds !== undefined) {
    if (!Array.isArray(r.kinds) || !r.kinds.length || r.kinds.some((k) => !(KINDS as readonly unknown[]).includes(k))) {
      throw new InvalidRule(`kinds must list one or more of ${KINDS.join(", ")}.`);
    }
    kinds = [...new Set(r.kinds as WorkItemKind[])];
  }
  if (!Array.isArray(r.conditions) || !r.conditions.length || r.conditions.length > MAX_CONDITIONS) {
    throw new InvalidRule(`The rule needs 1 to ${MAX_CONDITIONS} conditions.`);
  }
  const conditions = r.conditions.map(readCondition);
  const rawAction = r.action as Record<string, unknown> | undefined;
  if (!rawAction || !(ACTIONS as readonly unknown[]).includes(rawAction.kind)) throw new InvalidRule(`Then must be one of ${ACTIONS.join(", ")}.`);
  const action: Action = { kind: rawAction.kind as ActionKind };
  if (rawAction.note !== undefined) {
    const note = typeof rawAction.note === "string" ? rawAction.note.trim() : "";
    if (!note || note.length > MAX_NOTE) throw new InvalidRule(`The note must be 1 to ${MAX_NOTE} characters.`);
    action.note = note;
  }
  if (action.kind === "flag" && !action.note) throw new InvalidRule("A flag rule needs a note: what a person must fix.");
  return { name, enabled, trigger: trigger as Trigger, ...(kinds ? { kinds } : {}), conditions, action };
}

function matches(condition: Condition, item: WorkItem, context: RuleContext): boolean {
  const field = FIELDS[condition.field];
  const have = field.read(item, context);
  const { test, value } = condition;
  const empty = have === null || have === "";
  if (test === "is_empty") return empty;
  if (test === "is_not_empty") return !empty;
  if (empty) return test === "is_not" || test === "is_not_one_of" || test === "does_not_contain";
  if (field.kind === "number" || field.kind === "money") {
    const n = have as number;
    const v = value as number;
    if (test === "more_than") return n > v;
    if (test === "at_most") return n <= v;
    return test === "is" ? n === v : n !== v;
  }
  const left = norm(have);
  if (test === "is_one_of") return (value as string[]).some((v) => norm(v) === left);
  if (test === "is_not_one_of") return !(value as string[]).some((v) => norm(v) === left);
  if (test === "contains") return left.includes(norm(value));
  if (test === "does_not_contain") return !left.includes(norm(value));
  if (test === "starts_with") return left.startsWith(norm(value));
  return test === "is" ? left === norm(value) : left !== norm(value);
}

export type Verdict = "proceed" | "hold" | "skip" | "no_charge";
export type RuleHit = { ruleId: string; name: string; action: ActionKind; note: string | null };
export type Decision = { verdict: Verdict; hits: RuleHit[]; flags: RuleHit[] };

/**
 * What the enabled rules say about one item, in rule order. Same order of
 * precedence as live Flow: a matching no_charge rule wins over every hold
 * rule (a $0 remake is never billed, so "No amount" must not hold it) and
 * over skip rules below it; skip wins over hold. Flag rules never stop an
 * item; they add notes.
 */
export function decide(rules: readonly Rule[], item: WorkItem, trigger: Trigger, context: RuleContext): Decision {
  const live = rules.filter(
    (r) => r.enabled && r.trigger === trigger && (!r.kinds || r.kinds.includes(item.kind)) && r.conditions.every((c) => matches(c, item, context)),
  );
  const hit = (r: Rule): RuleHit => ({ ruleId: r.id, name: r.name, action: r.action.kind, note: r.action.note ?? null });
  const flags = live.filter((r) => r.action.kind === "flag").map(hit);
  const free = live.findIndex((r) => r.action.kind === "no_charge");
  const skips = live.filter((r, at) => r.action.kind === "skip" && (free < 0 || at < free));
  if (skips.length) return { verdict: "skip", hits: skips.map(hit), flags };
  if (free >= 0) return { verdict: "no_charge", hits: [hit(live[free])], flags };
  const holds = live.filter((r) => r.action.kind === "hold");
  if (holds.length) return { verdict: "hold", hits: holds.map(hit), flags };
  return { verdict: "proceed", hits: [], flags };
}

/** Starter rules for a new book, from live Flow's first fixed settings. A person can change or turn off each one. */
export function starterRules(): RuleBody[] {
  return [
    { name: "No amount", enabled: true, trigger: "item_ready", kinds: ["job", "invoice"], conditions: [{ field: "amount", test: "at_most", value: 0 }], action: { kind: "hold" } },
    { name: "Old item", enabled: true, trigger: "item_ready", conditions: [{ field: "age_days", test: "more_than", value: 90 }], action: { kind: "hold" } },
    { name: "Changed in Xero", enabled: true, trigger: "source_changed", conditions: [{ field: "source", test: "is", value: "xero" }], action: { kind: "hold", note: "Xero changed a record Flow holds. Check which copy is right." } },
  ];
}

const WHEN: Record<Trigger, string> = { item_ready: "an item is ready", source_changed: "the other system changes a record" };
const THEN: Record<ActionKind, string> = { hold: "a person decides", skip: "only a person acts", flag: "add a note", no_charge: "keep it, never bill it" };

/** A rule in plain words, for approval prompts: "On. When ..., for ..., if ..., then ...". */
export function ruleSentence(rule: RuleBody): string {
  const shown = (v: unknown): string => (Array.isArray(v) ? v.map(shown).join(", ") : String(v));
  const ifs = rule.conditions.map(
    (c) => `${FIELDS[c.field]?.label.toLowerCase() ?? c.field} ${c.test.replace(/_/g, " ")}${c.value === undefined ? "" : ` ${shown(c.value)}`}`,
  );
  return [
    rule.enabled ? "On" : "Off",
    `When ${WHEN[rule.trigger]}`,
    rule.kinds?.length ? `for ${rule.kinds.join(", ")}` : "for every kind",
    ifs.length ? `if ${ifs.join(" and ")}` : "always",
    `then ${THEN[rule.action.kind]}${rule.action.note ? ` (${rule.action.note})` : ""}`,
  ].join(", ");
}
