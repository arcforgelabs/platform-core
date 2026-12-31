import { Type } from "typebox";
import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";

import xeroCore, {
  DEFAULT_AUDIT_RECORDS,
  MAX_AUDIT_RECORDS,
  readStatus,
  runChanges,
  CHANGE_KINDS,
  runEvidenceAttachments,
  runEvidenceAudit,
} from "./core.js";

const plugin = defineToolPlugin({
  id: "arcforgelabs-xero",
  name: "Xero",
  description: "Connect OpenClaw to Xero to track cash flow, manage invoices and bills, review financial reports and prepare accounting changes for your approval.",
  activation: {
    onStartup: true,
    onCommands: ["xero"],
  },
  configSchema: Type.Object(
    {
      connectorRoot: Type.Optional(
        Type.String({ description: "Absolute path to extensions/xero/connector when outside the repository layout." }),
      ),
      commandTimeoutMs: Type.Optional(
        Type.Integer({ minimum: 1000, maximum: 120000, default: 30000 }),
      ),
      sharedServiceAutoStart: Type.Optional(
        Type.Boolean({
          default: true,
          description: "Start a gateway-owned shared Xero MCP server when none answers on 127.0.0.1:8796.",
        }),
      ),
    },
    { additionalProperties: false },
  ),
  tools: (tool) => [
    tool({
      name: "xero_status",
      label: "Xero status",
      description: "Read local Xero connector, OAuth, pinned-organisation, rate-limit, lock, and MCP readiness without network access or mutation.",
      parameters: Type.Object({}, { additionalProperties: false }),
      execute: async (_params, config) => readStatus(config),
    }),
    tool({
      name: "xero_changes",
      label: "Xero changes",
      description: "Read one page (100) of invoices, bills, payments, contacts, credit notes or bank transactions changed since a time, oldest change first, using Xero's If-Modified-Since. Each record has its Xero ID, updated_at and a SHA-256 of its JSON, so a sync can skip records it already holds. Follow next_page until it is null; keep newest_updated_at as the next since. Read-only.",
      parameters: Type.Object(
        {
          kind: Type.Union(CHANGE_KINDS.map((kind) => Type.Literal(kind))),
          since: Type.Optional(Type.String({ description: "ISO 8601 time. Leave out for a full read." })),
          page: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000, default: 1 })),
        },
        { additionalProperties: false },
      ),
      execute: async (params, config) => runChanges(config, params),
    }),
    tool({
      name: "xero_evidence_attachments",
      label: "Xero bill attachments",
      description: "List or download the original uploaded file on a Xero bill/invoice (PDF/JPEG), not Xero's generated invoice PDF. Download returns the file inline as base64 (content_base64, filename, content_type, byte_count), up to 4 MiB; it never writes a host file. Use for OCR.",
      parameters: Type.Object(
        {
          action: Type.Union([Type.Literal("list"), Type.Literal("download")]),
          kind: Type.Union([
            Type.Literal("bill"),
            Type.Literal("invoice"),
            Type.Literal("credit-note"),
            Type.Literal("quote"),
            Type.Literal("contact"),
            Type.Literal("bank-transaction"),
            Type.Literal("bank-transfer"),
            Type.Literal("manual-journal"),
            Type.Literal("purchase-order"),
          ]),
          object_id: Type.String({ description: "Xero object UUID. For bills this is InvoiceID." }),
          filename: Type.Optional(Type.String({ description: "Attachment FileName from action=list. Required for download." })),
        },
        { additionalProperties: false },
      ),
      execute: async (params, config) => runEvidenceAttachments(config, params),
    }),
    tool({
      name: "xero_evidence_audit",
      label: "Xero attachment audit",
      description: "Read-only sweep of which bills/invoices lack a stapled source document. Returns the report inline with totals; record lists are capped at max_records.",
      parameters: Type.Object(
        {
          kinds: Type.Optional(Type.Array(Type.Union([Type.Literal("bill"), Type.Literal("invoice"), Type.Literal("bank-transaction")]))),
          max_records: Type.Optional(
            Type.Integer({ minimum: 1, maximum: MAX_AUDIT_RECORDS, default: DEFAULT_AUDIT_RECORDS, description: "Cap on each returned missing-record list; totals are always complete." }),
          ),
        },
        { additionalProperties: false },
      ),
      execute: async (params, config) => runEvidenceAudit(config, params),
    }),
  ],
});

const registerTool = plugin.register.bind(plugin);
plugin.register = (api) => {
  registerTool(api);
  xeroCore.register(api);
};

export default plugin;
