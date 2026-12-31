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

From the repository root, run the local checks first. They cover the
Python tests, command-line tools, finance rules and MCP wrappers. You
can run them without signing in to Xero.

```bash
extensions/xero/connector/scripts/validate-xero
```

Read the report for failed or skipped checks. The protocol test needs
the official MCP package. To download or update it and repeat the checks,
run `extensions/xero/connector/scripts/validate-xero --prepare`.

For a separate test with Xero, follow the [setup guide](docs/install.md).
Choose a demo organisation and read its details and accounts. Leave all
bookkeeping records unchanged.

## Open Questions

- `[question]` Should the encrypted local file token store later grow an OS
  keychain or hardware-backed key backend?
- `[question]` Should the official MCP wrapper remain a runtime patcher or move
  to a maintained source fork once live validation stabilizes?
- `[question]` Which live tenant and demo records should be used for the first
  read-only OAuth/MCP smoke?
