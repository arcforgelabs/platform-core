import { defineFeaturePlugin } from "openclaw/plugin-sdk/feature-plugin";
import { contract } from "./contract.js";
import { listView, summarise, todayIn } from "./ledger.js";
import { readRule, type RuleBody } from "./rules/engine.js";
import { checkRuleSave, checkSettle, describeChange, describeRule, Grants } from "./rules/gate.js";
import { emptySource, type LedgerSource } from "./source.js";
import type { WorkItemKind } from "./storage/books.js";
import { FlowStore } from "./storage/store.js";

type Ctx = { source: string };
const actorOf = (context?: Ctx) => (context?.source === "tool" ? "agent" : context?.source === "command" ? "command" : "operator");

/** Builds the operations over one ledger source and one store; exported for tests. */
export function handlers(
  source: LedgerSource,
  store: FlowStore,
  now: () => Date = () => new Date(),
  timeZone?: string,
  grants: Grants = new Grants(),
  /** Tells open screens to refresh after a write. */
  changed: () => void = () => {},
) {
  const wrote = <T>(value: T) => {
    changed();
    return value;
  };
  const settle = async (input: { orgId?: string; requestId: string; sequence: number }, apply: boolean, context?: Ctx) => {
    const orgId = store.orgFor(input.orgId).orgId;
    const books = await store.books(orgId);
    const decision = await books.decideChange(input.sequence);
    const actor = actorOf(context);
    checkSettle(decision, actor, () => grants.take(Grants.key(orgId, decision.change, apply)));
    return wrote(await books.settleChange({ requestId: input.requestId, actor, sequence: input.sequence, sha256: decision.change.sha256, apply }));
  };
  return {
    summary: async () => {
      const today = todayIn(timeZone, now());
      const [status, invoices] = await Promise.all([source.status(), source.invoices()]);
      return { ...status, today, ...summarise(invoices, today) };
    },
    invoices: async ({ view, limit }: { view: "draft" | "awaiting" | "overdue" | "paid" | "void"; limit?: number }) => {
      const today = todayIn(timeZone, now());
      return { invoices: listView(await source.invoices(), view, today, limit ?? 50) };
    },
    organisations: async () => ({
      organisations: store.organisations().map(({ booksFile: _file, ...org }) => org),
    }),
    "organisation.add": async ({ label, xeroTenantId }: { label: string; xeroTenantId?: string }) => {
      const { booksFile: _file, ...org } = store.addOrganisation(label, xeroTenantId);
      return org;
    },
    "source.check": async ({ orgId, source: ref }: { orgId?: string; source: { provider: string; key: string; sha256: string } }) =>
      (await store.books(orgId)).sourceCheck(ref),
    "work.write": async (
      input: { orgId?: string; requestId: string; items: Parameters<Awaited<ReturnType<FlowStore["books"]>>["writeBatch"]>[0]["items"] },
      context?: Ctx,
    ) => wrote(await (await store.books(input.orgId)).writeBatch({ requestId: input.requestId, actor: actorOf(context), items: input.items })),
    "work.get": async ({ orgId, id }: { orgId?: string; id: string }) => {
      const books = await store.books(orgId);
      const [item, history] = await Promise.all([books.getWorkItem(id), books.history(id)]);
      return { item, history: history.slice(-1000) };
    },
    rules: async ({ orgId }: { orgId?: string }) => ({ rules: await (await store.books(orgId)).rules() }),
    "rule.save": async (
      input: { orgId?: string; requestId: string; id?: string; revision?: number; rule: unknown },
      context?: Ctx,
    ) => {
      const orgId = store.orgFor(input.orgId).orgId;
      const actor = actorOf(context);
      checkRuleSave(actor, () => grants.take(Grants.ruleKey(orgId, input)));
      return wrote(
        await (await store.books(orgId)).saveRule({
          requestId: input.requestId,
          actor,
          id: input.id,
          revision: input.revision,
          rule: input.rule,
        }),
      );
    },
    "rules.decide": async ({ orgId, id, trigger }: { orgId?: string; id: string; trigger?: "item_ready" | "source_changed" }) =>
      (await store.books(orgId)).decide({ id, trigger: trigger ?? "item_ready" }),
    "work.counts": async ({ orgId }: { orgId?: string }) => (await store.books(orgId)).counts(),
    "work.list": async ({ orgId, kind, limit }: { orgId?: string; kind?: WorkItemKind; limit?: number }) => ({
      items: await (await store.books(orgId)).listWorkItems({ kind, limit }),
    }),
    changes: async ({ orgId, limit }: { orgId?: string; limit?: number }) => ({
      changes: await (await store.books(orgId)).openChanges(limit),
    }),
    "change.get": async ({ orgId, sequence }: { orgId?: string; sequence: number }) =>
      (await store.books(orgId)).decideChange(sequence),
    "change.apply": (input: { orgId?: string; requestId: string; sequence: number }, context?: Ctx) => settle(input, true, context),
    "change.dismiss": (input: { orgId?: string; requestId: string; sequence: number }, context?: Ctx) => settle(input, false, context),
    inbox: async ({ orgId }: { orgId?: string }) => ({ open: (await (await store.books(orgId)).openInbox()).slice(0, 1000) }),
  };
}

/**
 * before_tool_call: when the rules hold a change, ask the person through
 * OpenClaw's plugin approval before an agent applies it or keeps Flow's
 * record; when they skip it, block the call. Every rule change an agent
 * proposes asks the person too. An approval leaves a one-time grant that the
 * operation itself takes (src/rules/gate.ts).
 */
export function changeGate(store: FlowStore, grants: Grants) {
  const ask = (text: { title: string; description: string }, key: string) => ({
    requireApproval: {
      ...text,
      severity: "warning" as const,
      allowedDecisions: ["allow-once" as const, "deny" as const],
      timeoutMs: 600_000,
      onResolution: (resolution: string) => {
        if (resolution === "allow-once") grants.add(key);
      },
    },
  });
  return async (event: { toolName: string; params: Record<string, unknown> }) => {
    if (event.toolName === "flow_save_rule") {
      const params = event.params as { orgId?: string; id?: string; revision?: number; rule?: unknown };
      let org: string;
      let after: RuleBody;
      let before: RuleBody | undefined;
      try {
        org = store.orgFor(params.orgId).orgId;
        after = readRule(params.rule);
        if (params.id) before = (await (await store.books(org)).rules()).find((r) => r.id === params.id);
      } catch {
        return undefined; // the operation refuses it: no grant, or the real error
      }
      return ask(describeRule(after, before), Grants.ruleKey(org, { id: params.id, revision: params.revision, rule: params.rule }));
    }
    const apply = event.toolName === "flow_apply_change";
    if (!apply && event.toolName !== "flow_dismiss_change") return undefined;
    const { orgId, sequence } = event.params as { orgId?: string; sequence?: unknown };
    if (typeof sequence !== "number") return undefined; // the operation's own input check refuses it
    let decision;
    let org: string;
    try {
      org = store.orgFor(orgId).orgId;
      decision = await (await store.books(org)).decideChange(sequence);
    } catch {
      return undefined; // the operation reports the real error
    }
    if (decision.verdict === "skip") {
      return { block: true, blockReason: `Rule "${decision.hits[0]!.name}": automations never act on this change. A person settles it in Flow.` };
    }
    if (decision.verdict === "proceed" || decision.change.state !== "open") return undefined;
    return ask(describeChange(decision, apply), Grants.key(org, decision.change, apply));
  };
}

export default defineFeaturePlugin({
  contract,
  name: "Flow by Arc Forge",
  description: "Accounts and work: Flow's own book of record, kept in sync with Xero, managed by talking to your agent.",
  setup(api, events) {
    const store = new FlowStore(() => api.runtime.state.resolveStateDir(process.env));
    const grants = new Grants();
    api.registerService?.({ id: "flow-books", start: () => store.reopen(), stop: () => store.close() });
    api.on("before_tool_call", changeGate(store, grants));
    return handlers(emptySource, store, undefined, undefined, grants, () => events.emit("changed", { at: new Date().toISOString() }));
  },
});

