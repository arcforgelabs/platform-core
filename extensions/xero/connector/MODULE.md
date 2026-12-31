# Xero Connector

Status: `prototype-core`

Last updated: 2026-06-07.

## Intent

Provide a reusable Xero plugin across MCP, CLI, and agent harnesses. The core
plugin should let users authorize their own Xero account through their own
developer app, then expose Xero's official MCP/API surface with local token
refresh, rate-limit guardrails, finance-rule helpers, and manual reconciliation guidance.

## Users

- Local finance operator using Codex, Claude Desktop, or CLI.
- Developer building finance-ops workflows on top of Xero.
- Agent performing Xero API reads and preflighted writes for an authenticated local
  operator.

## Inputs

- Xero OAuth authorization through the customer's own Xero app.
- Local refresh-token state and active tenant selection.
- Accounting object requests for contacts, invoices, accounts, bank transactions, expenses, and reports.
- Finance-rule files for naming conventions, mappings, dedup, and audit output.
- Official Xero docs for current behavior.

## Outputs

- Xero API reads and writes through MCP/CLI.
- Local auth status, tenant status, and rate-limit status.
- Dry-run and apply audit reports.
- MCP tool surface.

## Included Assets

- Components: `components/mcp/xero`.
- Plugin package: `extensions/xero`.
- Local CLI/MCP wrapper: `extensions/xero/connector/cli`, `extensions/xero/connector/mcp`.
- Finance rules: `extensions/xero/connector/finance-rules`.
- Docs: plugin architecture, implementation plan, source migration
  notes, and official documentation freshness manifest.
- Prototype MCP: copied Python source at `components/mcp/xero`.

## Harness Compatibility

| Harness | Status | Notes |
| --- | --- | --- |
| Codex | `prototype` | Repo-local plugin package with MCP + CLI exists. |
| Claude Desktop | `prototype` | `xero-mcp-local print-config --harness claude-desktop` emits local wrapper config. |
| OpenClaw | `prototype` | Reusable CLI/MCP surfaces exist; live tenant proof remains pending. |
| Claude Code | `prototype-source` | Existing Python MCP source was built for Claude Code and remains prior art. |

## Boundaries

Generic Xero connector code must not include one business's private account
mappings, tax treatment decisions, customer bookkeeping rules, or local secret
item names as defaults. Reusable rule schemas belong in the plugin; private
rules belong in deployment config or a private finance-ops package.

Never print access tokens, refresh tokens, `BW_SESSION`, client secrets, MFA
codes, cookies, browser profile data, or authorization headers.

The core Xero plugin must not package login automation, MFA retrieval,
credential entry, or Cloudflare/security-control bypass behavior.

Register only reviewed official reads. Route writes through preflight workflows.

## Proof Status

- `[validated]` Source MCP server exists at `components/mcp/xero` with Python FastMCP implementation.
- `[validated]` Official Xero MCP server exists at `XeroAPI/xero-mcp-server`
  and is published as `@xeroapi/xero-mcp-server`.
- `[prototype]` Local PKCE CLI exists at `extensions/xero/connector/cli/xero`; its token
  store writes an encrypted JSON envelope by default when Python `cryptography`
  is available and migrates legacy plaintext on save. Offline tests cover PKCE
  authorization URL construction, localhost callback handling, token exchange,
  tenant fetch, active-tenant selection, and token persistence.
- `[prototype]` Read-only Organisation and Accounts smoke commands exist for
  live tenant validation.
- `[prototype]` Official MCP runtime patcher/launcher exists at
  `extensions/xero/connector/mcp/xero-mcp-local`.
- `[prototype]` Official MCP pre-dispatch governor, shared JSON minute/day
  budget store, safe rate-header observation, bounded one-shot Retry-After
  handling, and `xero rate status` exist. JSON-backed FIFO operation lock
  commands exist. Offline tests cover direct CLI Accounting API budget
  accounting, minute/app exhaustion, DayLimit pressure, and redacted status
  output. Live tenant header smoke and live multi-process contention proof are
  still planned.
- `[prototype]` Generic finance-rules template, parser/mapping helpers,
  snapshot duplicate checks, and `xero audit dry-run` exist.
  Read-only reference snapshot fetch/list commands and targeted live-check
  commands exist. `xero reports get` covers profit and loss, balance sheet,
  trial balance, aged receivables, and aged payables. `xero evidence` covers
  allowlisted history notes and attachments. `xero prework create` provides
  dry-run-first API pre-work for payments, bank transactions, bank transfers,
  and manual journals with redacted apply-report ledger entries. Live tenant
  smoke and broader live write flows are still planned.
- `[prototype]` Install docs, OAuth/MFA docs, limits docs, workflow playbooks,
  harness-specific MCP config snippets for generic JSON, Claude Desktop,
  and Codex, and a dated official-docs freshness manifest exist.
- `[prototype]` Repo-local Codex plugin scaffold exists at `extensions/xero` with
  `.codex-plugin/plugin.json`, `.mcp.json`, and plugin skill shim.

## Smoke Test

After the core MVP implementation, install fresh, run `xero auth login`, select
a tenant, start the MCP, and run read-only organisation/accounts smoke checks
without touching live bookkeeping data.

Current local non-live validation:

```bash
extensions/xero/connector/scripts/validate-xero
python3 extensions/xero/connector/tests/test_xero_core.py
scripts/forge-tools module validate extensions/xero/connector
scripts/forge-tools run xero doctor
scripts/forge-tools run xero auth app-config
extensions/xero/connector/cli/xero rate unblock-day-limit --holder validator --reason local-validator --day-key 2026-06-06 --unblock-store /tmp/xero-rate-unblock-validator.json
extensions/xero/connector/cli/xero-smoke
scripts/forge-tools run xero auth status
scripts/forge-tools run xero rate status --include-cli
scripts/forge-tools run xero lock status
scripts/forge-tools run xero rules validate --rules extensions/xero/connector/finance-rules/templates/default-rules.json
extensions/xero/connector/mcp/xero-mcp-local self-test
extensions/xero/connector/mcp/xero-workflows-mcp self-test
extensions/xero/connector/mcp/xero-mcp-local status
extensions/xero/connector/mcp/xero-mcp-local surface --strict
extensions/xero/connector/mcp/xero-mcp-local protocol-smoke --strict
extensions/xero/connector/mcp/xero-mcp-local print-config --harness claude-desktop
extensions/xero/scripts/install-xero-plugin --target generic --dry-run
extensions/xero/connector/mcp/xero-mcp-local --cache "$(mktemp -d)" prepare
python3 /dev/null/no-validator extensions/xero
```

## Open Questions

- `[question]` Should the encrypted local file token store later grow an OS
  keychain or hardware-backed key backend?
- `[question]` Should the official MCP wrapper remain a runtime patcher or move
  to a maintained source fork once live validation stabilizes?
- `[question]` Which live tenant and demo records should be used for the first
  read-only OAuth/MCP smoke?
