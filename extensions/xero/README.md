# Xero for OpenClaw

Give your AI agent access to your Xero organisation and choose how much it can do.

- Track cash flow, income and expenses.
- Review invoices, bills, payments and receipts.
- Generate financial reports and compare budgets.
- Identify overdue accounts and missing documents.
- Prepare and update accounting records with your approval.
- Get step-by-step guidance for bank reconciliation.

Choose between **Basic**, **Full read** and **Full access**. Review proposed changes before they are posted to Xero.

## Upgrading to 2026.12.4

Bank reconciliation is now guidance only. The Xero skill explains how to
review statement lines in the browser. This plugin no longer controls a
browser or exposes a reconciliation command. Recording a payment through
the API does not clear a bank statement line.

Remove obsolete reconciliation grants and restart the Gateway and any
separately managed Xero service. Check a fresh agent session after the
upgrade. If you configured an external connector, update it too.

## Connect to Xero in OpenClaw

1. Enable the plugin, restart the Gateway, and reload OpenClaw. As a Gateway
   administrator open **Pages → Xero** on your HTTPS Gateway. If the page is
   missing, check that custom plugin UI is allowed or use the CLI below.
2. Copy the redirect URL shown there. In [Xero Developer](https://developer.xero.com/app/manage)
   select **New app → Multiple organisations → Mobile or desktop apps, or AI
   assistants (PKCE)**. Register that URL, review the terms and copy the
   **Client ID** from Configuration. Use a dedicated PKCE app for
   each Gateway. Repeating sign-in with the same app and login can disconnect
   the other installation.
3. Enter the Client ID and the email you use to sign in to Xero. The app
   owner may use a different address. Check agent tool access first. One
   connection is shared across this Gateway.
4. Choose **Basic** to read settings, invoices, contacts, bank transactions and payments.
   **Full read** adds manual journals, budgets, attachments, profit and loss,
   balance sheet, aged reports and trial balance. **Full access** adds supported
   changes to invoices, payments, bank transactions, manual journals, contacts,
   attachments and settings. Payroll requires separate CLI consent. Your Xero
   role and each agent’s tools still limit access. Require a matching preview and
   operator confirmation before posting changes.
5. Choose **Connect to Xero** and **Continue to Xero**. Sign in, select one
   organisation and review the permissions. Approve within ten minutes. OpenClaw
   automatically connects the verified organisation. If the sign-in tab stays
   open, return to **Pages → Xero** to see the result. The connection check reads organisation
   details. Reports require permission in Xero. Never paste a password, code
   or token into chat.

## Manage permissions from 2026.12.6

Open **Pages → Xero → Manage permissions** to increase access on an existing
connection. Use the same Xero account, registered callback and organisation.
The Gateway checks the login, organisation and selected access before saving automatically.
[Xero adds permissions](https://developer.xero.com/documentation/guides/oauth2/scopes)
on repeat sign-in. To reduce access, disconnect this app in Xero Connected Apps
and have the operator reset the local connection before signing in again.
Signing in again may invalidate the previous login even if you cancel locally.
Check the connection after any interrupted change.

Cancel stops local setup. It cannot undo consent already given in Xero.
If you picked the wrong organisation, open that organisation in Xero,
go to **Connected Apps**, and disconnect the dedicated app you registered
for this Gateway before retrying. Keep other integrations connected.

If a reverse proxy serves OpenClaw under a path prefix, also forward
`GET /xero/oauth/callback` at the HTTPS origin root to the same Gateway.
Preserve the query string and keep it out of access logs. Opening that URL
without parameters should show “Missing or invalid OAuth state.”

The page requires the Gateway-managed Xero service and encrypted storage. It cannot change the approved login, app or pinned organisation during an upgrade.
Use the operator CLI for other scope combinations. Its default is Full access.

## Upgrading to 2026.12.3

Run a fresh preview with the target organisation connected. Use its complete
JSON report within 30 minutes on the same connector. Each report works once.
The connector checks the operation, method, destination and full request,
including values hidden in the preview. It saves a private digest beside the
token store. Offline previews, earlier versions and general audit reports
cannot authorise a write. If a request times out, check Xero before making
another preview so you do not record a change twice.

Bill review limits PDF input to 32 MiB. The built-in reader allows up to
4 MiB per stream and 16 MiB across streams. Poppler runs only where
Python can restrict child process memory and file sizes. On other systems the connector uses its
built-in text and embedded JPEG reader. Review the original document if
extraction fails.

## OAuth setup

Each customer uses their own Xero app. Arc Forge does not ship or run a shared
Xero app, and no Arc Forge service takes part in the login.

1. Sign in at [developer.xero.com](https://developer.xero.com/app/manage) and
   create an app of type **Auth code with PKCE** (no client secret).
2. Add the redirect URI that `xero auth app-config` prints (for example
   `http://localhost:8765/callback`, or the Gateway `/xero/oauth/callback`
   route when the box serves it).
3. Give the client ID to the connector. The client ID is not a secret.

```sh
xero auth configure-app --client-id <your-app-client-id>
# On a Gateway server, also pass:
#   --redirect-uri https://<gateway-public-origin>/xero/oauth/callback
xero auth app-config --strict
xero auth login --print-url
xero tenants list --refresh
xero tenants use <tenant-id>
xero smoke organisation
```

`configure-app` writes `~/.config/arc-forge-tools/xero/oauth-app.json` with mode
`0600`. `ARC_FORGE_XERO_CLIENT_ID` and `ARC_FORGE_XERO_REDIRECT_URI` override it.

PKCE verifiers and Xero tokens stay on the installation, in the connector's
local protected store. Only a successful token exchange plus an organisation
API check proves the connection. Do not put tokens, tenant IDs or populated
profile packs in this package.

## Xero API compatibility

Use HTTPS for a Gateway redirect. For local testing, Xero accepts
`http://localhost`, not a numeric loopback redirect. The connector uses
[granular scopes](https://developer.xero.com/documentation/guides/oauth2/scopes).
If your app still uses broad accounting scopes, reauthorize with granular
scopes before 13 September 2027.

The CLI and official MCP server default to the free app's 1,000 calls per
organisation per day. For a paid app, set `ARC_FORGE_XERO_DAY_LIMIT=5000`
in both environments and restart the service. Xero's Remote MCP and API
[share this allowance](https://developer.xero.com/documentation/best-practices/api-call-efficiencies/rate-limits/).

Submit sales invoices and bills separately, with a preflight report for
each batch. If Xero reports a daily invoice email limit, retry after reset.
The plugin does not queue email. See the [Xero changelog](https://developer.xero.com/changelog).

## One connection, one organisation

Each installation holds one Xero connection and acts only on its pinned
organisation. A login keeps an existing pin that is still authorised, and
pins the organisation itself only when the grant covers exactly one. Otherwise
nothing is pinned and every API call refuses until an operator runs
`xero tenants use <tenant-id>`. Nothing falls back to another
organisation, and agent tools take no tenant argument. A leftover registry from
the retired multi-business layout makes every command refuse until it is
removed.

## Shared MCP server (0.4+)

The `xero` MCP server is one shared streamable-HTTP server at
`http://127.0.0.1:8796/mcp`. It is not a stdio process per agent session.
Every session on the Gateway shares one backend chain: the official Xero Node
server and the workflows companion. Stdio MCP runtimes are
session-scoped in OpenClaw and stay alive until the session is reset, so the
old per-session chain grew with the number of sessions.

The plugin owns the server. At Gateway start a background service probes
`/healthz`. If nothing healthy answers, it starts one server, restarts it if
it crashes, and stops it with the Gateway. Because the plugin starts it, the
server always runs the current plugin version after `openclaw plugins update`
and a Gateway restart. If an operator already runs the systemd unit
(`xero-mcp service install`), the plugin stands down. Set
`plugins.entries.arcforgelabs-xero.config.sharedServiceAutoStart` to `false`
to require an external server.

The server starts its backend chain as soon as it starts. New sessions do
not wait for it: `initialize` answers at once and `tools/list` comes from the
tool catalogue cached on disk, refreshed whenever a backend comes up with a
changed list. Only the first start after an install or upgrade, with no cache
yet, holds `tools/list`, for at most 8 seconds.

Timeouts: `connectionTimeoutMs` is 5 s, so a wedged server costs a new session
at most 5 s. `requestTimeoutMs` stays 130 s because OpenClaw 9.8 applies it to
tool calls too, and a call can queue for up to 120 s on the account-wide
operation lock. OpenClaw also uses it as the tool-listing timeout, but listing
answers from the cache.

The server binds loopback only and checks `Host`/`Origin`. Tokens never
reach it through the environment; they stay in the encrypted local store.

```sh
openclaw mcp status --verbose          # xero: streamable-http, 127.0.0.1:8796
xero-mcp health                        # exit 0 when every backend is up
```

`xero_status` reports the same health under `sharedService`. As a safety net
for any remaining stdio MCP servers, set `mcp.sessionIdleTtlMs` (for example
`600000`, 10 minutes). Apply plugin installs and updates with a Gateway restart.

## Tool policy

Use [OpenClaw tool policy](https://docs.openclaw.ai/tools/multi-agent-sandbox-tools)
to set access per agent. These examples use OpenClaw 2026.12. Choose one row and merge the names into
`agents.entries.<existing-agent-id>.tools.allow` on an already routed agent.
Keep existing ownership, bindings and unrelated grants. Each allowlist limits
the whole agent. Profiles, global rules and sandboxes can narrow it further.
Deny wins.

| Access | Example tool allowlist |
| --- | --- |
| Status | `["xero_status"]` |
| Reader | `["xero_status", "xero_changes"]` |
| Planner | `["xero_status", "xero__xero_audit_dry_run", "xero__xero_documents_create_preview"]` |
| Poster | `["xero_status", "xero__xero_audit_dry_run", "xero__xero_documents_create"]` |

The reader can read changed records across all supported kinds. Grant
`xero_evidence_attachments` or `xero_evidence_audit` separately for evidence.
To block Xero on a general agent, deny `xero_*` (covers native and MCP names).
Avoid a blanket plugin or server grant for restricted agents.

The `xero` MCP server exposes reviewed official reads and separate workflows.
For each of `xero_documents_create`, `xero_documents_update`, `xero_documents_action`,
`xero_reference_upsert` and `xero_prework_create`, prepend `xero__` for OpenClaw
and append `_preview` for simulation only. A preview can save local audit
evidence. It rejects apply arguments. The unsuffixed workflow can post changes
with `apply: true` and a preflight report. Obtain operator confirmation first.
Payroll, exports and local rules require separate grants.

These examples limit tool calls through OpenClaw. They do not change OAuth
scopes or isolate the shared localhost service. Keep shell, direct HTTP,
browser and credential access away from restricted agents. Restart the
Gateway and any separately managed service after upgrading. Check the tool
list in a fresh session for each agent before connecting live data.

## OpenClaw surfaces

- Native MCP server: `xero` (shared streamable HTTP, loopback)
- Read-only local tool: `xero_status`
- Read-only change feed: `xero_changes` (one page of invoices, bills,
  payments, contacts, credit notes or bank transactions changed since a time,
  read with If-Modified-Since, oldest change first, each record with a SHA-256
  so a sync client such as Flow skips records it already holds)
- Read-only Xero tools: `xero_evidence_attachments` (list, or download a
  bill's original upload as base64) and `xero_evidence_audit` (bills or
  invoices with no source document)
- Read-only Gateway bindings: `xero.status`, `xero.oauth.contract`,
  `xero.connection`, `xero.tenants.local`. `xero.connection` runs one local
  `auth status` call and returns one plain state: `ready`, `needs-sign-in`,
  `needs-approval`, `no-organisation`, `choose-organisation` or
  `unavailable`. `plugins.inspect` cannot report this sign-in, because the
  connector keeps its own approved-identity token store.
- CLI command: `openclaw xero ...`

## Host files

The native and MCP evidence tools accept no output paths. `xero_evidence_attachments`
download returns `content_base64` with `filename`, `content_type`, and
`byte_count`, up to 4 MiB; larger files fail closed. `xero_evidence_audit`
returns its report inline, with full totals and each missing-record list capped
by `max_records` (default 200, maximum 1000).

The five MCP exports for tracking P&L, account transactions, payments, aged
receivables and aged payables return UTF-8 CSV in `stdout_json.content_csv`
with the report metadata. Outputs over 4 MiB fail without returning partial
content. Narrow the period or use the operator CLI for larger files.
Bill review returns extracted text and metadata. Use the attachment tool to
retrieve the original for visual review. Files used during a call stay in a
private temporary directory and are removed when the call finishes.

Remove `out_path`, `out_dir`, `rules`, `snapshots` and `audit_dir` from MCP
requests. The connector uses its configured rules, snapshot and audit stores.
Posting still takes the preflight report reference. Restart the MCP service
and refresh tool lists after upgrading. Operators can still save files via
the CLI.

```sh
xero evidence attachments download bill <InvoiceID> <FileName> --out <path>
xero evidence audit --kinds bill --out <path>
```

The package is OpenClaw-only. It does not publish Codex, Claude, or
ClawHub catalog metadata.
