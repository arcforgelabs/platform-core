import { defineControlUiPlugin, type ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";
import { createFeatureClient } from "openclaw/plugin-sdk/feature-contract";
import { contract } from "./contract.js";
import "./control-ui.css";

/**
 * Flow's native screens: one page (and a side panel for phones) with four
 * tabs over the book of record. Overview counts, Work lists items, Changes
 * lets a person apply or keep each change from Xero, Rules turns rules on
 * and off. A person's tap here is the approval: the gate only asks agents
 * and scripts (src/rules/gate.ts).
 */

type Item = { id: string; kind: string; displayRef: string | null; state: string; currency: string | null; amountCents: number | null; updatedAt: string };
type Hit = { ruleId: string; name: string; action: string; note: string | null };
type Change = {
  verdict: "proceed" | "hold" | "skip" | "no_charge";
  hits: Hit[];
  flags: Hit[];
  change: { sequence: number; provider: string; item: Item; proposed: { state: string; amountCents?: number; currency?: string; displayRef?: string } };
};
type Rule = {
  id: string; revision: number; name: string; enabled: boolean; trigger: string; kinds?: string[];
  conditions: { field: string; test: string; value?: unknown }[]; action: { kind: string; note?: string };
};
type Counts = { byKind: { kind: string; state: string; count: number }[]; openChanges: number };

const TABS = [
  ["overview", "Overview"],
  ["work", "Work"],
  ["changes", "Changes"],
  ["rules", "Rules"],
] as const;
type Tab = (typeof TABS)[number][0];

const KINDS: Array<[string, string]> = [
  ["invoice", "Invoices"],
  ["bill", "Bills"],
  ["payment", "Payments"],
  ["credit_note", "Credits"],
  ["job", "Jobs"],
];
const KIND_LABEL: Record<string, string> = { invoice: "Invoice", bill: "Bill", payment: "Payment", credit_note: "Credit", job: "Job", status_update: "Update" };
const VERDICT: Record<Change["verdict"], string> = { proceed: "Ready", hold: "Needs a person", skip: "Person only", no_charge: "No charge" };
const THEN: Record<string, string> = { hold: "a person decides", skip: "only a person acts", flag: "add a note", no_charge: "keep, never bill" };
const WHEN: Record<string, string> = { item_ready: "an item is ready", source_changed: "Xero changes a record" };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function money(cents: number | null | undefined, currency: string | null | undefined): string {
  if (cents === null || cents === undefined) return "—";
  if (!currency) return (cents / 100).toFixed(2);
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(cents / 100);
}

const ref = (item: Item) => item.displayRef ?? KIND_LABEL[item.kind] ?? item.kind;
const sentence = (r: Rule) => {
  const shown = (v: unknown): string => (Array.isArray(v) ? v.map(shown).join(", ") : VALUE[String(v)] ?? String(v));
  const ifs = r.conditions.map((c) => `${FIELD[c.field] ?? c.field} ${c.test.replace(/_/g, " ")}${c.value === undefined ? "" : ` ${shown(c.value)}`}`);
  return `When ${WHEN[r.trigger] ?? r.trigger}, if ${ifs.join(" and ")}, then ${THEN[r.action.kind] ?? r.action.kind}.`;
};
const FIELD: Record<string, string> = { kind: "kind", state: "state", amount: "amount", currency: "currency", age_days: "age (days)", display_ref: "number", source: "source" };
const VALUE: Record<string, string> = { xero: "Xero" };
const requestId = () => `ui-${crypto.randomUUID()}`;

/** Put text on the clipboard; falls back to a hidden text box where the clipboard API is blocked. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const area = el("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) throw new Error("Copy is blocked here.");
  }
}

/** A "Copy error" button: the copied text is a prompt an agent can act on with Flow's tools. */
function copyButton(label: string, prompt: () => string): HTMLButtonElement {
  const button = el("button", "flow-btn flow-btn--copy", label);
  button.type = "button";
  button.addEventListener("click", async () => {
    try {
      await copyText(prompt());
      button.textContent = "Copied";
    } catch {
      button.textContent = "Copy blocked";
    }
    setTimeout(() => (button.textContent = label), 2000);
  });
  return button;
}

/** A red box: what went wrong in plain words, and Copy error. */
function errorBox(message: string, prompt: () => string): HTMLElement {
  const box = el("div", "flow-error");
  box.setAttribute("role", "alert");
  box.append(el("p", "flow-error-text", message), copyButton("Copy error", prompt));
  return box;
}

const SAFE = "Do not apply a change, keep a record, or change a rule without my yes. Tell me what is wrong, which system is right, and the exact fix.";

/** The prompt for one change: ids, the rules that matched, and the Flow tool calls that read every part. */
function changePrompt(c: Change, error?: string): string {
  const { item, proposed, sequence, provider } = c.change;
  const rules = [...c.hits, ...c.flags].map((h) => `- Rule "${h.name}" (id ${h.ruleId}): ${THEN[h.action] ?? h.action}${h.note ? `. Note: ${h.note}` : ""}`);
  return [
    error ? `Flow could not settle a change from ${providerName(provider)}.` : `A change from ${providerName(provider)} waits for a person in Flow.`,
    `Record: ${ref(item)} (${KIND_LABEL[item.kind] ?? item.kind}, Flow ID ${item.id}). Change: inbox entry ${sequence}.`,
    `Flow has: ${item.state}, ${money(item.amountCents, item.currency)}. ${providerName(provider)} has: ${proposed.state}, ${money(proposed.amountCents ?? null, proposed.currency ?? item.currency)}.`,
    `Rules say: ${VERDICT[c.verdict]}.`,
    ...rules,
    ...(error ? [`Error: ${error}`] : []),
    "",
    "Please:",
    `1. Read the change: flow_get_change {"sequence": ${sequence}}`,
    `2. Read Flow's record and its history: flow_get_work_item {"id": "${item.id}"}`,
    `3. Read the record in ${providerName(provider)} itself (its tools), not Flow's copy.`,
    "4. Read the rules: flow_rules {}",
    "5. Check every open change for this record: flow_list_changes {}",
    SAFE,
  ].join("\n");
}

const providerName = (provider: string) => VALUE[provider] ?? provider;

function mountAccounts(container: HTMLElement, context: ControlUiViewContext<unknown>, compact: boolean) {
  const feature = createFeatureClient(contract, context.host);
  const root = el("section", compact ? "flow-dash flow-dash--compact" : "flow-dash");
  const title = el("h1", "flow-title", "Accounts");
  const tabs = el("div", "flow-tabs");
  tabs.setAttribute("role", "tablist");
  const body = el("div", "flow-body");
  body.setAttribute("aria-live", "polite");
  root.append(title, tabs, body);
  container.append(root);

  let stop: (() => void) | undefined;
  let kindFilter: string | undefined;
  let current: Tab = "overview";
  let focusRule: string | undefined;
  const fail = (error: Error) => {
    if (context.signal.aborted) return;
    const none = /No organisation/.test(error.message);
    const view = TABS.find(([id]) => id === current)?.[1] ?? current;
    body.replaceChildren(
      errorBox(none ? "No books yet. Ask your agent to set up Flow." : `Flow could not load ${view}: ${error.message}`, () =>
        [
          none ? "Flow has no organisation yet, so its Accounts screens are empty." : `Flow's Accounts screen could not load the ${view} tab.`,
          `Error: ${error.message}`,
          "",
          "Please:",
          "1. List Flow's organisations: flow_organisations {}",
          none
            ? "2. If there is none, add one with flow_add_organisation and the Xero organisation's tenant ID, then check the Xero sync automation."
            : "2. Call the same read yourself (flow_count_work_items, flow_list_work_items, flow_list_changes or flow_rules) and tell me the full error.",
          SAFE,
        ].join("\n"),
      ),
    );
  };
  /**
   * Run a write from a button. On failure the row turns red and shows the
   * error with Copy error; the next successful refresh redraws the row.
   */
  const act = async (button: HTMLButtonElement, row: HTMLElement, prompt: (error: string) => string, run: () => Promise<unknown>) => {
    button.disabled = true;
    row.querySelector(":scope > .flow-error")?.remove();
    try {
      await run();
    } catch (error) {
      // The Gateway shows a plugin's own refusal only as "plugin session action failed".
      const raw = (error as Error).message;
      const message = /plugin session action failed/.test(raw) ? "Flow refused this. Copy error and ask your agent why." : raw;
      button.disabled = false;
      row.classList.add("flow-row--error");
      row.append(errorBox(message, () => prompt(message)));
    }
  };
  const ruleLink = (hit: Hit) => {
    const link = el("button", "flow-link", `Rule: ${hit.name}`);
    link.type = "button";
    link.title = "Open this rule";
    link.addEventListener("click", () => {
      focusRule = hit.ruleId;
      show("rules");
    });
    const line = el("p", "flow-muted");
    line.append(link);
    if (hit.note) line.append(document.createTextNode(` · ${hit.note}`));
    return line;
  };

  const views: Record<Tab, () => () => void> = {
    overview: () =>
      feature.watch("work.counts", {}, {
        events: ["changed"],
        onError: fail,
        onChange: (value) => {
          const c = value as Counts;
          const cards = el("div", "flow-cards");
          const card = (label: string, text: string, tone?: string, go?: Tab) => {
            const node = el(go ? "button" : "div", tone ? `flow-card flow-card--${tone}` : "flow-card");
            node.append(el("span", "flow-card-label", label), el("strong", "flow-card-value", text));
            if (go) node.addEventListener("click", () => show(go));
            return node;
          };
          cards.append(card("Needs a person", String(c.openChanges), c.openChanges ? "alert" : undefined, "changes"));
          for (const [kind, label] of KINDS) {
            const rows = c.byKind.filter((r) => r.kind === kind);
            if (rows.length) cards.append(card(label, String(rows.reduce((n, r) => n + r.count, 0))));
          }
          body.replaceChildren(cards);
          if (!c.byKind.length) body.append(el("p", "flow-empty", "No work yet. The Xero sync fills this in."));
        },
      }),
    work: () =>
      feature.watch("work.list", { ...(kindFilter ? { kind: kindFilter as never } : {}), limit: 100 }, {
        events: ["changed"],
        onError: fail,
        onChange: (value) => {
          const items = (value as { items: Item[] }).items;
          const chips = el("div", "flow-chips");
          for (const [kind, label] of [["", "All"], ...KINDS]) {
            const chip = el("button", kind === (kindFilter ?? "") ? "flow-chip flow-chip--on" : "flow-chip", label);
            chip.setAttribute("aria-pressed", String(kind === (kindFilter ?? "")));
            chip.addEventListener("click", () => {
              kindFilter = kind || undefined;
              show("work");
            });
            chips.append(chip);
          }
          const list = el("ul", "flow-list");
          for (const item of items) {
            const row = el("li", "flow-row");
            const main = el("div", "flow-row-main");
            main.append(el("strong", "", ref(item)), el("span", "flow-muted", `${KIND_LABEL[item.kind] ?? item.kind} · ${item.state.toLowerCase()}`));
            row.append(main, el("span", "flow-amount", money(item.amountCents, item.currency)));
            list.append(row);
          }
          body.replaceChildren(chips, items.length ? list : el("p", "flow-empty", "Nothing here."));
        },
      }),
    changes: () =>
      feature.watch("changes", { limit: 100 }, {
        events: ["changed"],
        onError: fail,
        onChange: (value) => {
          const changes = (value as { changes: Change[] }).changes;
          if (!changes.length) {
            body.replaceChildren(el("p", "flow-empty", "No changes wait for you."));
            return;
          }
          const list = el("ul", "flow-list");
          // Changes for one record settle newest first; settling the newest closes the older ones.
          const newest = new Map<string, number>();
          for (const c of changes) newest.set(c.change.item.id, Math.max(newest.get(c.change.item.id) ?? 0, c.change.sequence));
          for (const c of changes) {
            const { item, proposed, sequence } = c.change;
            const older = newest.get(item.id)! > sequence;
            const row = el("li", older ? "flow-change flow-change--older" : "flow-change");
            const head = el("div", "flow-row-main");
            head.append(el("strong", "", ref(item)), el("span", `flow-pill flow-pill--${c.verdict}`, VERDICT[c.verdict]));
            const diff = el("p", "flow-diff");
            diff.textContent = `${item.state.toLowerCase()} → ${proposed.state.toLowerCase()} · ${money(item.amountCents, item.currency)} → ${money(proposed.amountCents ?? null, proposed.currency ?? item.currency)}`;
            row.append(head, diff);
            if (older) {
              row.append(el("p", "flow-muted", "A newer change for this record is below. Settling that one closes this one."));
              list.append(row);
              continue;
            }
            for (const hit of [...c.hits, ...c.flags]) row.append(ruleLink(hit));
            const buttons = el("div", "flow-actions");
            const apply = el("button", "flow-btn flow-btn--primary", "Apply");
            apply.setAttribute("aria-label", `Apply the Xero change to ${ref(item)}`);
            apply.addEventListener("click", () =>
              act(apply, row, (e) => changePrompt(c, `Apply: ${e}`), () => feature.invoke("change.apply", { requestId: requestId(), sequence })),
            );
            const keep = el("button", "flow-btn", "Keep");
            keep.setAttribute("aria-label", `Keep Flow's record for ${ref(item)}`);
            keep.addEventListener("click", () =>
              act(keep, row, (e) => changePrompt(c, `Keep: ${e}`), () => feature.invoke("change.dismiss", { requestId: requestId(), sequence })),
            );
            buttons.append(apply, keep, copyButton("Copy for agent", () => changePrompt(c)));
            row.append(buttons);
            list.append(row);
          }
          body.replaceChildren(list);
        },
      }),
    rules: () =>
      feature.watch("rules", {}, {
        events: ["changed"],
        onError: fail,
        onChange: (value) => {
          const rules = (value as { rules: Rule[] }).rules;
          const list = el("ul", "flow-list");
          for (const r of rules) {
            const row = el("li", r.id === focusRule ? "flow-row flow-row--focus" : "flow-row");
            row.id = `flow-rule-${r.id}`;
            const main = el("div", "flow-row-main flow-row-main--stack");
            main.append(el("strong", "", r.name), el("span", "flow-muted", sentence(r)));
            const toggle = el("button", r.enabled ? "flow-switch flow-switch--on" : "flow-switch");
            toggle.setAttribute("role", "switch");
            toggle.setAttribute("aria-checked", String(r.enabled));
            toggle.setAttribute("aria-label", `${r.name}: ${r.enabled ? "on" : "off"}`);
            toggle.title = r.enabled ? "On" : "Off";
            toggle.addEventListener("click", () => {
              const { id, revision, name, trigger, kinds, conditions, action } = r;
              const rule = { name, enabled: !r.enabled, trigger, ...(kinds ? { kinds } : {}), conditions, action };
              const prompt = (e: string) =>
                [
                  `Flow could not turn the money rule "${name}" ${rule.enabled ? "on" : "off"}.`,
                  `Rule ID ${id}, revision ${revision}. The rule: ${sentence(r)}`,
                  `Error: ${e}`,
                  "",
                  "Please:",
                  "1. Read the rules: flow_rules {}",
                  "2. If the revision moved, someone changed the rule since this screen loaded: show me both versions.",
                  SAFE,
                ].join("\n");
              void act(toggle, row, prompt, () => feature.invoke("rule.save", { requestId: requestId(), id, revision, rule: rule as never }));
            });
            row.append(main, toggle);
            list.append(row);
          }
          body.replaceChildren(list);
          if (focusRule) {
            document.getElementById(`flow-rule-${focusRule}`)?.scrollIntoView({ block: "center" });
            focusRule = undefined;
          }
        },
      }),
  };

  const buttons = new Map<Tab, HTMLButtonElement>();
  for (const [id, label] of TABS) {
    const tab = el("button", "flow-tab", label);
    tab.setAttribute("role", "tab");
    tab.addEventListener("click", () => show(id));
    buttons.set(id, tab);
    tabs.append(tab);
  }
  function show(tab: Tab) {
    stop?.();
    current = tab;
    for (const [id, button] of buttons) {
      button.setAttribute("aria-selected", String(id === tab));
      button.classList.toggle("flow-tab--on", id === tab);
    }
    body.replaceChildren(el("p", "flow-empty", "Loading…"));
    stop = views[tab]();
  }
  show("overview");
  return { dispose: () => { stop?.(); root.remove(); } };
}

export default defineControlUiPlugin({
  id: contract.pluginId,
  activate(host) {
    host.ui.registerPage({ id: "accounts", label: "Accounts", mount: (c, ctx) => mountAccounts(c, ctx, false) });
    host.ui.registerNavigation({ id: "accounts", label: "Accounts", page: { id: "accounts" }, icon: "barChart" });
    host.ui.registerPanel({ id: "accounts", label: "Accounts", mount: (c, ctx) => mountAccounts(c, ctx, true) });
  },
});
