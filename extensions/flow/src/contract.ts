import { Type } from "typebox";
import { defineFeatureContract } from "openclaw/plugin-sdk/feature-contract";

const Money = Type.Record(Type.String({ maxLength: 3 }), Type.Integer(), {
  description: "Amount in cents, per currency code.",
});

const Invoice = Type.Object({
  id: Type.String(),
  number: Type.String(),
  contact: Type.String(),
  status: Type.String(),
  total: Type.Number(),
  amountDue: Type.Number(),
  currency: Type.String(),
  date: Type.String(),
  dueDate: Type.Optional(Type.String()),
  updatedAt: Type.String(),
});

const View = Type.Union([
  Type.Literal("draft"),
  Type.Literal("awaiting"),
  Type.Literal("overdue"),
  Type.Literal("paid"),
  Type.Literal("void"),
]);


const OrgId = Type.Optional(
  Type.String({ pattern: "^[0-9a-f-]{36}$", description: "Organisation ID. Leave out to use the first connected organisation." }),
);
const RecordId = Type.String({ pattern: "^[0-9a-f-]{36}$", description: "Hidden record ID (UUID v7). It never changes." });
const Organisation = Type.Object({
  orgId: Type.String(),
  label: Type.String(),
  xeroTenantId: Type.Union([Type.String(), Type.Null()]),
  state: Type.Union([Type.Literal("initializing"), Type.Literal("ready")]),
});
const Kind = Type.Union([
  Type.Literal("job"),
  Type.Literal("invoice"),
  Type.Literal("bill"),
  Type.Literal("payment"),
  Type.Literal("credit_note"),
  Type.Literal("status_update"),
]);
const Source = Type.Object(
  {
    provider: Type.String({ pattern: "^[a-z][a-z0-9-]{0,39}$", description: "Where the record came from, such as xero." }),
    key: Type.String({ minLength: 1, maxLength: 300, description: "The record's ID in that system, such as a Xero InvoiceID." }),
    sha256: Type.String({ pattern: "^[a-f0-9]{64}$", description: "SHA-256 of the source record as read." }),
  },
  { additionalProperties: false },
);
const NewItem = Type.Object(
  {
    kind: Kind,
    state: Type.String({ minLength: 1, maxLength: 40 }),
    displayRef: Type.Optional(Type.String({ minLength: 1, maxLength: 80, description: "Optional display number, such as INV-0042. May repeat." })),
    currency: Type.Optional(Type.String({ pattern: "^[A-Z]{3}$" })),
    amountCents: Type.Optional(Type.Integer({ description: "Whole cents." })),
    source: Type.Optional(Source),
  },
  { additionalProperties: false },
);
const WorkItem = Type.Object({
  id: Type.String(),
  kind: Kind,
  displayRef: Type.Union([Type.String(), Type.Null()]),
  state: Type.String(),
  currency: Type.Union([Type.String(), Type.Null()]),
  amountCents: Type.Union([Type.Integer(), Type.Null()]),
  revision: Type.Integer(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});
const Outcome = Type.Union([
  Type.Object({ outcome: Type.Literal("created"), id: Type.String() }),
  Type.Object({ outcome: Type.Literal("unchanged"), id: Type.String() }),
  Type.Object({ outcome: Type.Literal("held"), id: Type.String(), inbox: Type.Integer() }),
  Type.Object({
    outcome: Type.Literal("settled"),
    id: Type.String(),
    inbox: Type.Integer(),
    state: Type.Union([Type.Literal("applied"), Type.Literal("dismissed")]),
  }),
]);

const Trigger = Type.Union([Type.Literal("item_ready"), Type.Literal("source_changed")], {
  description: "When: item_ready (ready for its next step) or source_changed (the other system changed it).",
});
const ActionKind = Type.Union([Type.Literal("hold"), Type.Literal("skip"), Type.Literal("flag"), Type.Literal("no_charge")]);
const RuleBody = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 120 }),
    enabled: Type.Optional(Type.Boolean()),
    trigger: Type.Optional(Trigger),
    kinds: Type.Optional(Type.Array(Kind, { minItems: 1, maxItems: 6, description: "Leave out to match every kind." })),
    conditions: Type.Array(
      Type.Object(
        {
          field: Type.String({ description: "kind, state, amount, currency, age_days, display_ref or source." }),
          test: Type.String({ description: "more_than, at_most, is, is_not, is_one_of, is_not_one_of, contains, does_not_contain, starts_with, is_empty, is_not_empty." }),
          value: Type.Optional(Type.Union([Type.String(), Type.Number(), Type.Array(Type.String(), { maxItems: 50 })])),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 10 },
    ),
    action: Type.Object(
      { kind: ActionKind, note: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })) },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
const SavedRule = Type.Object({
  id: Type.String(),
  position: Type.Integer(),
  revision: Type.Integer(),
  updatedAt: Type.String(),
  name: Type.String(),
  enabled: Type.Boolean(),
  trigger: Trigger,
  kinds: Type.Optional(Type.Array(Kind)),
  conditions: Type.Array(Type.Unknown()),
  action: Type.Object({ kind: ActionKind, note: Type.Optional(Type.String()) }),
});
const RuleHit = Type.Object({ ruleId: Type.String(), name: Type.String(), action: ActionKind, note: Type.Union([Type.String(), Type.Null()]) });

const InboxEntry = Type.Object({
  sequence: Type.Integer(),
  provider: Type.String(),
  key: Type.String(),
  sha256: Type.String(),
  state: Type.Union([Type.Literal("open"), Type.Literal("applied"), Type.Literal("dismissed")]),
  item: WorkItem,
  proposed: NewItem,
});
const ChangeDecision = Type.Object({
  verdict: Type.Union([Type.Literal("proceed"), Type.Literal("hold"), Type.Literal("skip"), Type.Literal("no_charge")]),
  hits: Type.Array(RuleHit, { maxItems: 100 }),
  flags: Type.Array(RuleHit, { maxItems: 100 }),
  change: InboxEntry,
});
const SettleChange = Type.Object(
  {
    orgId: OrgId,
    requestId: Type.String({ pattern: "^[A-Za-z0-9_-]{8,96}$", description: "Your own ID for this decision, so a retry is safe." }),
    sequence: Type.Integer({ minimum: 1, description: "The inbox entry, from flow_source_inbox." }),
  },
  { additionalProperties: false },
);

export const contract = defineFeatureContract({
  pluginId: "arcforgelabs-flow",
  operations: {
    organisations: {
      kind: "query",
      description: "List the organisations Flow keeps books for.",
      input: Type.Object({}, { additionalProperties: false }),
      output: Type.Object({ organisations: Type.Array(Organisation, { maxItems: 100 }) }),
      tool: { name: "flow_organisations", label: "List organisations" },
    },
    "organisation.add": {
      kind: "action",
      description: "Start a book of record for one organisation. Give the Xero tenant ID when the organisation is a Xero organisation.",
      input: Type.Object(
        {
          label: Type.String({ minLength: 1, maxLength: 80 }),
          xeroTenantId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
        },
        { additionalProperties: false },
      ),
      output: Organisation,
      tool: { name: "flow_add_organisation", label: "Add organisation" },
    },
    "source.check": {
      kind: "query",
      description:
        "Before writing a record read from another system, check it: missing (new), unchanged (same hash, nothing to write) or changed (send it to Flow; it goes to the inbox).",
      input: Type.Object({ orgId: OrgId, source: Source }, { additionalProperties: false }),
      output: Type.Object({
        state: Type.Union([Type.Literal("missing"), Type.Literal("unchanged"), Type.Literal("changed")]),
        workItemId: Type.Union([Type.String(), Type.Null()]),
      }),
      tool: { name: "flow_source_check", label: "Check a source record" },
    },
    "work.write": {
      kind: "action",
      description:
        "Write work items (jobs, invoices, bills, payments) to Flow's book of record, all or nothing. Reusing a request ID returns the first receipt. A changed source record never overwrites Flow's copy; it goes to the inbox.",
      input: Type.Object(
        {
          orgId: OrgId,
          requestId: Type.String({ pattern: "^[A-Za-z0-9_-]{8,96}$", description: "Your own ID for this batch, so a retry is safe." }),
          items: Type.Array(NewItem, { minItems: 1, maxItems: 500 }),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({
        requestId: Type.String(),
        outcomes: Type.Array(Outcome, { maxItems: 500 }),
        duplicateDisplayRefs: Type.Array(Type.String(), { maxItems: 500 }),
      }),
      tool: { name: "flow_write_work_items", label: "Write work items" },
    },
    "work.get": {
      kind: "query",
      description: "Read one work item and its history by its hidden ID.",
      input: Type.Object({ orgId: OrgId, id: RecordId }, { additionalProperties: false }),
      output: Type.Object({
        item: Type.Union([WorkItem, Type.Null()]),
        history: Type.Array(
          Type.Object({ at: Type.String(), actor: Type.String(), requestId: Type.String(), change: Type.Unknown() }),
          { maxItems: 1000 },
        ),
      }),
      tool: { name: "flow_get_work_item", label: "Read a work item" },
    },
    inbox: {
      kind: "query",
      description: "List source records that changed in the other system and wait for a rule or a person.",
      input: Type.Object({ orgId: OrgId }, { additionalProperties: false }),
      output: Type.Object({
        open: Type.Array(
          Type.Object({ sequence: Type.Integer(), provider: Type.String(), key: Type.String(), workItemId: Type.String() }),
          { maxItems: 1000 },
        ),
      }),
      tool: { name: "flow_source_inbox", label: "Source inbox" },
    },
    rules: {
      kind: "query",
      description: "List the book's fixed money rules (When, If, Then) in order.",
      input: Type.Object({ orgId: OrgId }, { additionalProperties: false }),
      output: Type.Object({ rules: Type.Array(SavedRule, { maxItems: 100 }) }),
      tool: { name: "flow_rules", label: "List rules" },
    },
    "rule.save": {
      kind: "action",
      description:
        "Add a fixed money rule, or change one (give its id and the revision you read). Then: hold (a person decides), skip (automations never act), flag (goes on, with a note), no_charge (kept, never billed). Rules are never deleted; set enabled false.",
      input: Type.Object(
        {
          orgId: OrgId,
          requestId: Type.String({ pattern: "^[A-Za-z0-9_-]{8,96}$", description: "Your own ID for this change, so a retry is safe." }),
          id: Type.Optional(RecordId),
          revision: Type.Optional(Type.Integer({ minimum: 1 })),
          rule: RuleBody,
        },
        { additionalProperties: false },
      ),
      output: SavedRule,
      tool: { name: "flow_save_rule", label: "Save a rule" },
    },
    "rules.decide": {
      kind: "query",
      description:
        "Ask the rules about one work item: proceed, hold, skip or no_charge, with the rules that matched and any flag notes. Reads only; it changes nothing.",
      input: Type.Object({ orgId: OrgId, id: RecordId, trigger: Type.Optional(Trigger) }, { additionalProperties: false }),
      output: Type.Object({
        verdict: Type.Union([Type.Literal("proceed"), Type.Literal("hold"), Type.Literal("skip"), Type.Literal("no_charge")]),
        hits: Type.Array(RuleHit, { maxItems: 100 }),
        flags: Type.Array(RuleHit, { maxItems: 100 }),
        item: WorkItem,
      }),
      tool: { name: "flow_decide", label: "Check the rules" },
    },
    "work.counts": {
      kind: "query",
      description: "Count work items by kind and state, and the changes that wait for a decision.",
      input: Type.Object({ orgId: OrgId }, { additionalProperties: false }),
      output: Type.Object({
        byKind: Type.Array(Type.Object({ kind: Kind, state: Type.String(), count: Type.Integer() }), { maxItems: 1000 }),
        openChanges: Type.Integer(),
      }),
      tool: { name: "flow_count_work_items", label: "Count work items" },
    },
    "work.list": {
      kind: "query",
      description: "List work items, newest first, optionally of one kind.",
      input: Type.Object(
        { orgId: OrgId, kind: Type.Optional(Kind), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) },
        { additionalProperties: false },
      ),
      output: Type.Object({ items: Type.Array(WorkItem, { maxItems: 200 }) }),
      tool: { name: "flow_list_work_items", label: "List work items" },
    },
    changes: {
      kind: "query",
      description: "List open changes from the other system, oldest first, each with what the rules say.",
      input: Type.Object({ orgId: OrgId, limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }, { additionalProperties: false }),
      output: Type.Object({ changes: Type.Array(ChangeDecision, { maxItems: 200 }) }),
      tool: { name: "flow_list_changes", label: "List changes" },
    },
    "change.get": {
      kind: "query",
      description:
        "Read one source inbox entry: Flow's record, the change the other system proposes, and what the source_changed rules say (proceed, hold or skip).",
      input: Type.Object({ orgId: OrgId, sequence: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
      output: ChangeDecision,
      tool: { name: "flow_get_change", label: "Read a change" },
    },
    "change.apply": {
      kind: "action",
      description:
        "Apply a change from the other system to Flow's record. When a rule holds it, the person is asked to approve first; when a rule skips it, only a person can apply it in Flow.",
      input: SettleChange,
      output: InboxEntry,
      tool: { name: "flow_apply_change", label: "Apply a change" },
    },
    "change.dismiss": {
      kind: "action",
      description: "Close a source inbox entry and keep Flow's record as it is. History keeps the decision.",
      input: SettleChange,
      output: InboxEntry,
      tool: { name: "flow_dismiss_change", label: "Keep Flow's record" },
    },
    summary: {
      kind: "query",
      description:
        "Read the accounts dashboard: invoice counts per view (draft, awaiting payment, overdue, paid, void), money owed and money overdue, and when the copy was last refreshed.",
      input: Type.Object({}, { additionalProperties: false }),
      output: Type.Object({
        connected: Type.Boolean(),
        lastSyncAt: Type.Optional(Type.String()),
        today: Type.String(),
        counts: Type.Object({
          draft: Type.Integer(),
          awaiting: Type.Integer(),
          overdue: Type.Integer(),
          paid: Type.Integer(),
          void: Type.Integer(),
        }),
        owed: Money,
        overdue: Money,
      }),
      tool: { name: "flow_summary", label: "Accounts summary" },
    },
    invoices: {
      kind: "query",
      description:
        "List sales invoices in one view: draft, awaiting (approved and not paid), overdue, paid or void. Overdue and awaiting list the oldest due date first.",
      input: Type.Object(
        {
          view: View,
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
        },
        { additionalProperties: false },
      ),
      output: Type.Object({ invoices: Type.Array(Invoice, { maxItems: 200 }) }),
      tool: { name: "flow_list_invoices", label: "List invoices" },
    },
  },
  events: {
    changed: Type.Object({ at: Type.String() }),
  },
});
