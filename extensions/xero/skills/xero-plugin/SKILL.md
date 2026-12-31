---
name: xero
description: "Check cash flow, profit and loss, outstanding invoices, overdue bills and missing receipts. Prepare transactions, preview changes and guide bank reconciliation."
---

# Use Xero

Use the bundled Xero MCP and CLI to inspect cashflow, profit and loss, aged
receivables/payables, accounts, payments, unentered bills, and tenant status.
Confirm the active tenant before interpreting figures or preparing a write.
Require a matching preview and operator confirmation before writes.

## Authentication

The customer uses their own Xero app (auth code with PKCE). Its client ID is
NOT a secret: never request it through a secret-input tool or redact it in a
login request. Never ask for a Xero client secret or copy auth codes into
SecretRef.

- First check `xero auth status`; do not replace a working grant unnecessarily.
- If `xero auth app-config --strict` reports no client ID, ask the customer to
  create an app at developer.xero.com with the printed redirect URI, then run
  `xero auth configure-app --client-id <id>`. On a Gateway server, add
  `--redirect-uri https://<gateway-public-origin>/xero/oauth/callback` and put
  that URI on the Xero app; a localhost callback never reaches a server.
- `xero auth login --print-url` prints the Xero authorize link. Deliver that
  link exactly, preferably as **Connect Xero**. Never reconstruct it.
- Keep that process alive for the login. Do not create multiple concurrent
  waiters.
- The user completes Xero login/MFA/consent. The browser confirms receipt only;
  verify CLI success and `xero smoke organisation` before declaring connected.

## Unentered bills (any organisation)

High-level product. It works the same for every Xero org.

Org-specific policy does **not** belong here: approver, email-to-bills address,
default GL codes, known suppliers, Hubdoc habits. Those live in that org's
local bill runbook and `finance-rules.json`. If a local `xero-bills` runbook
skill exists, follow it after the generic loop below.

Copy [references/org-bill-runbook.template.md](references/org-bill-runbook.template.md)
into the org workspace and keep it there. This skill stays generic.

1. Confirm the active tenant is the intended organisation.
2. `xero_bills_inbox` — DRAFT ACCPAY already ingested (email-to-bills or published Hubdoc).
3. `xero_bills_review` — extracted text and mapping suggestions. Download the original inline for visual review.
4. Confirm supplier, dates, totals, and lines from the file. Native OCR is untrusted and does not learn.
5. Dry-run `xero_documents_update` kind `bill` only with operator authorisation.
6. After a confirmed coding decision: `xero_bills_learn`, then update the org runbook.

Not in this product: Hubdoc documents not yet published to Xero; Xero Files
without `files` scope; Xero's generated invoice PDF (that is not the supplier
upload).

Lower-level attachment tools: `xero_evidence_attachments` lists a bill's
attachments, or downloads one inline as `content_base64` (4 MiB limit).
`xero_evidence_audit` finds bills with `HasAttachments=false` and returns the
report inline. The MCP exports return CSV text in `stdout_json.content_csv`
up to 4 MiB. Narrow the period for larger results. Never pass output paths
or storage directories to agent tools.

## Bank reconciliation in the browser

Final statement matching is browser-only in this integration. Explain these
steps to the user. Leave the browser and the final decision to them. Do not
automate the Xero interface or request a browser connection.

1. Confirm the organisation, bank account, currency and statement period.
   In Xero, open **Accounting → Bank accounts** and choose **Reconcile**
   for that account.
2. Compare the money in or out, amount, payee, date and reference on the
   statement line with the transaction and its supporting evidence.
3. If Xero suggests the right entry, check it before selecting **OK**.
   Otherwise use **Find & Match**. For a combined payment, check that the
   selected entries add up to the statement amount. Never create a second
   payment for an invoice or bill already marked paid.
4. For money moving between the organisation’s own accounts, check for an
   existing transfer before using **Transfer**. Use **Create** only for a
   genuinely new transaction with confirmed account and tax details.
5. Leave uncertain matches, fees or unexplained differences for review.
   Check the reconciled entries and compare the closing statement balance
   with the bank statement for the same date.

Use permitted API reads to explain likely matches. Distinguish a proposed
match from a confirmed one. An API payment record alone provides no proof
that the statement line has cleared. See [Xero’s reconciliation guide](https://central.xero.com/0/article/Reconcile-your-bank-account).

## Operating rules

- Respect the agent's tool grants. Use the matching `_preview` tool for
  simulation when available. If a tool is unavailable, stop that action.
  Do not work around a missing grant through the CLI, browser or localhost.
- Prefer read-only reports and exports for financial questions.
- Before any write, run the exact command preview and attach its single-use
  report within 30 minutes. A general audit report cannot authorise a write.
- State the tenant and reporting period in the result.
- Keep tenant IDs, credentials, profile packs, and organisation-specific
  mappings outside this public package.
