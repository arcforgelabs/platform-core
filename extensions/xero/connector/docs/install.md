# Xero Plugin Install

## Own Xero app

Each customer creates their own Xero app at
[developer.xero.com](https://developer.xero.com/app/manage), of type
**Auth code with PKCE** (no client secret), and registers the redirect URI that
`xero auth app-config` prints. Arc Forge ships no shared Xero app. Users need
their own Xero account, access to a Xero organisation, and that app.

This connector is designed for local single-user operation.

## Prerequisites

- `python3`
- Python `cryptography` package for encrypted token storage
- `node`
- `npm`
- The client ID of your own Xero app, written to
  `~/.config/arc-forge-tools/xero/oauth-app.json` with
  `xero auth configure-app --client-id <id>`, or supplied in
  `ARC_FORGE_XERO_CLIENT_ID`

No browser automation dependency is required for the core MCP.

## Approved-user gate

The operator keeps a private list of people who can sign in. Set it up
on each computer that handles Xero sign-in. Keep the list out of the plugin
and the public repository.

1. Create the folder and file, or keep the ones you already use.

    ```sh
    mkdir -p ~/.config/arc-forge-tools/xero
    chmod 700 ~/.config/arc-forge-tools/xero
    touch ~/.config/arc-forge-tools/xero/approved-emails.txt
    chmod 600 ~/.config/arc-forge-tools/xero/approved-emails.txt
    ```

2. Open `approved-emails.txt` in a text editor. Enter one approved Xero
   sign-in email per line. Keep the other approved addresses.
3. Save the file before signing in. Empty lines and lines starting with
   `#` are ignored.

For a different file, set `ARC_FORGE_XERO_APPROVED_EMAILS_FILE` to its full
path. If the list is missing, empty or invalid, the connector blocks
sign-in, token creation, refresh and organisation selection. It also blocks
these actions if the email from Xero is missing from the list.

## First Run

For the repo-local Codex plugin package, use the installer:

```bash
extensions/xero/scripts/install-xero-plugin --target codex
```

To write your own Xero app's client ID to local config during install:

```bash
extensions/xero/scripts/install-xero-plugin --target codex --client-id <your-app-client-id>
```

The direct CLI equivalent is:

```bash
extensions/xero/connector/cli/xero auth configure-app --client-id <public-client-id>
extensions/xero/connector/cli/xero auth app-config --strict
```

To write only the local public-client-id config without preparing the MCP cache
or running smoke checks:

```bash
extensions/xero/scripts/install-xero-plugin --target codex --client-id <public-client-id> --client-id-only
```

For a no-change preview:

```bash
extensions/xero/scripts/install-xero-plugin --target codex --dry-run
```

The installer prepares the official MCP cache, validates the plugin package,
prints the MCP config snippet for the selected harness, and runs local
no-network readiness checks. It does not start OAuth or automate browser login.

Manual equivalent:

```bash
extensions/xero/connector/cli/xero doctor
extensions/xero/connector/cli/xero auth configure-app --client-id <public-client-id>
extensions/xero/connector/cli/xero auth app-config
extensions/xero/connector/scripts/validate-xero
extensions/xero/connector/mcp/xero-mcp-local prepare
extensions/xero/connector/mcp/xero-mcp-local status
extensions/xero/connector/mcp/xero-mcp-local protocol-smoke --strict
extensions/xero/connector/mcp/xero-workflows-mcp self-test
extensions/xero/connector/cli/xero auth login
extensions/xero/connector/cli/xero tenants list --refresh
extensions/xero/connector/cli/xero tenants use <tenant-id>
extensions/xero/connector/cli/xero doctor --strict
extensions/xero/connector/cli/xero smoke organisation
extensions/xero/connector/cli/xero smoke accounts
extensions/xero/connector/cli/xero-smoke --live-api
extensions/xero/connector/scripts/validate-xero --live-api
```

`auth login` opens the browser. The user signs in to Xero, completes MFA, chooses
the organisation, and grants consent. The CLI captures only the localhost OAuth
callback and writes local token state.

An installation holds one Xero connection and acts on one pinned organisation.
If the grant covers exactly one organisation, login pins it. If it covers
several and nothing is pinned yet, login pins none and every API call refuses
until `xero tenants use <tenant-id>` names the one organisation. No command
falls back to another organisation.

Token writes are atomic and keep a local `0600` backup of the previous token
store at `tokens.json.bak`. `xero auth status` reports whether that backup
exists without printing token material.

`auth app-config` is a no-network check for your own Xero app setup.
It prints the client-id source, localhost redirect URI, default scopes, and
confirms that no client secret is required for the PKCE flow. Client-id lookup
order is command argument, environment, local user config, then connector
config.

## MCP Config

Print a config snippet for the target harness:

```bash
extensions/xero/connector/mcp/xero-mcp-local status
extensions/xero/connector/mcp/xero-mcp-local surface
extensions/xero/connector/mcp/xero-mcp-local protocol-smoke --strict
extensions/xero/connector/mcp/xero-workflows-mcp self-test
extensions/xero/connector/mcp/xero-mcp-local print-config --harness claude-desktop
extensions/xero/connector/mcp/xero-mcp-local print-config --harness codex
extensions/xero/connector/mcp/xero-mcp-local print-config --harness generic
```

Then place the returned snippet in the harness's MCP config location.

The single public `xero` MCP server is an aggregator that proxies two backends
(stdio per client by default; one shared HTTP server with `serve`, see
[Shared MCP Service](#shared-mcp-service)):

- `xero-official`: the patched official Xero MCP package.
- `xero-workflows`: local finance-rule, audit, document action
  and API pre-work helper tools that delegate to
  `extensions/xero/connector/cli/xero`.

The runtime MCP config points at repo-local wrapper commands and local token/rate
state. It should not include `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET`,
`XERO_CLIENT_BEARER_TOKEN`, or `ARC_FORGE_XERO_CLIENT_ID`; the public OAuth
client ID is needed for setup/login only, not for launching the MCP server after
tokens are stored.

The MCP server command is:

```bash
extensions/xero/connector/mcp/xero-mcp-local run
```

The wrapper downloads Xero's official MCP package into
`~/.cache/arc-forge-tools/xero-mcp`, patches only the official auth client, and
runs the patched MCP over stdio.

`xero-mcp-local status` is a no-network readiness check. It verifies the local
cache, patch markers, local CLI path, Node/npm availability, and rate-status
store without refreshing OAuth or calling Xero.

`xero-mcp-local surface` is also no-network. It inventories the prepared
official MCP package and checks the required Xero API categories against
official MCP tools plus local CLI companion helpers.

`xero-mcp-local protocol-smoke --strict` starts the patched official MCP server
over stdio, completes MCP `initialize` and `tools/list`, then exits. It does not
invoke a Xero API tool, so it should not consume Xero API rate limit budget.

`xero-workflows-mcp self-test` validates the local companion MCP tool catalog
without contacting Xero.

## Shared MCP Service

`xero-mcp serve` runs the same aggregator as one long-lived streamable-HTTP
server. Every MCP client shares its one backend chain: the official Node server
plus the workflows companion, per business. Without it, each client starts its
own stdio chain. Use the shared server wherever many agent sessions run at
once, such as an OpenClaw Gateway.

```bash
extensions/xero/connector/mcp/xero-mcp serve                  # 127.0.0.1:8796, loopback only
extensions/xero/connector/mcp/xero-mcp health                 # exit 0 when every backend is up
curl -s http://127.0.0.1:8796/healthz               # same JSON; no secrets
```

- Transport: MCP Streamable HTTP at `/mcp`. `initialize` returns an
  `Mcp-Session-Id`; later requests must send it. The server answers with JSON
  and has no server-push stream, so `GET /mcp` returns 405. `DELETE /mcp` ends
  a session. A session ID the server does not know, for example after a
  service restart, is adopted rather than rejected.
- Binding is 127.0.0.1 or ::1 only. `Host` and `Origin` must be loopback.
- Backend calls are multiplexed: many sessions can have calls in flight at
  once, up to `ARC_FORGE_XERO_MCP_MAX_INFLIGHT` per backend (default 8). Each
  reply is routed to the request that asked for it.
- The backend chain starts with the server, not on the first request, and its
  two backends start in parallel. `initialize` never waits for them.
- `tools/list` is served from the tool catalogue, never from a backend round
  trip. The catalogue is each backend's live tool list once it is up, and
  until then the last one cached in
  `~/.config/arc-forge-tools/xero/mcp-catalog.json` (override:
  `ARC_FORGE_XERO_MCP_CATALOG`). The file is rewritten whenever a backend
  (re)starts with a different list, and ignored after a release or a change to
  the pinned official package. With no usable cache, the first start after an
  install or upgrade, `tools/list` waits up to
  `ARC_FORGE_XERO_MCP_COLD_LIST_WAIT` seconds (default 8) for the backends and
  then answers with what it has. `/healthz` shows each backend's `catalog`
  source: `live`, `cache` or `none`.
- A `tools/call` that arrives before its backend is up waits for it. A call
  waits at most 120 s for its backend, including any queue on the FIFO
  operation lock, then returns a clear error.
- A crashed backend is restarted with backoff. Its tools stay listed in the
  meantime, and a call made during the restart returns a clear error.
- OAuth refresh, the encrypted token store and rate governance are unchanged.
  Refresh is serialised by the store's cross-process guard, so many sessions
  produce one refresh. Token environment variables are stripped at startup.
- Port: `--port` or `ARC_FORGE_XERO_MCP_PORT`. The OpenClaw plugin expects
  `8796`.

### OpenClaw Gateway

The OpenClaw plugin (0.4+) declares `mcpServers.xero` as
`{"transport": "streamable-http", "url": "http://127.0.0.1:8796/mcp"}` and
owns the server through a plugin background service. At Gateway start the
service probes `/healthz`. If nothing answers, it starts
`xero-mcp serve --exit-with-parent`, restarts it if it crashes, and stops it
with the Gateway. No separate unit is needed, and the server follows plugin
updates after a Gateway restart. Managed plugin installs live in versioned
directories, so a unit file pointing at one goes stale on update. The plugin
stands down when another healthy server already holds the port. Set
`sharedServiceAutoStart: false` in the plugin config to require an external
server.

Timeouts: OpenClaw 9.8 gives an MCP server two settings. `connectionTimeoutMs`
bounds `initialize` (default 30 s); the plugin sets 5 s, so a wedged server
costs a new session 5 s at most. `requestTimeoutMs` bounds every request,
tool calls included. When it is set, OpenClaw also uses it as the session-start
tool-listing timeout; unset, listing gets 10 s and calls 60 s. There is no
separate list or call timeout, so the plugin keeps `requestTimeoutMs: 130000`
for calls queued on the operation lock. Listing answers from the cached
catalogue in milliseconds, so it never uses that budget.

Recommended Gateway safety net for any remaining stdio MCP servers:

```bash
openclaw config set mcp.sessionIdleTtlMs 600000
```

### systemd user unit (workstations, or external ownership)

```bash
extensions/xero/connector/mcp/xero-mcp service print          # review the unit
extensions/xero/connector/mcp/xero-mcp service install        # write, enable and start
extensions/xero/connector/mcp/xero-mcp service uninstall
journalctl --user -u arc-forge-xero-mcp -f
```

The unit runs `serve` as the current user with that user's token store. It
pins the `node`/`npm`/`python3` directories found at install time on `PATH`,
unsets token variables, sets `MemoryMax=768M`, and restarts on failure. Re-run
`service install` after moving or updating the connector. A user unit that must
run without a login session needs `loginctl enable-linger <user>`.

### Stdio fallback

Harnesses with no shared service, such as Codex and Claude Desktop, keep using
stdio: `extensions/xero/connector/mcp/xero-mcp run`, or
`extensions/xero/scripts/run-xero-mcp`. On OpenClaw, an operator can force stdio
with an `mcp.servers.xero` override. That brings back one chain per session.

## Codex Plugin Package

The Codex plugin in `extensions/xero` uses the same local MCP wrapper as
the connector. From the repository root, check the manifest's JSON syntax
with this command.

```bash
python3 -m json.tool extensions/xero/.codex-plugin/plugin.json > /dev/null
```

For the [connector checks](../MODULE.md#smoke-test), use a full checkout
of the repository.

## Local State

Default runtime paths:

- Tokens: `~/.config/arc-forge-tools/xero/tokens.json`
- Token encryption key: `~/.config/arc-forge-tools/xero/token-store.key`
- Rate status: `~/.config/arc-forge-tools/xero/rate-limit-status.json`
- Shared MCP/CLI rate budget: `~/.config/arc-forge-tools/xero/rate-limit-shared.json`
- Direct CLI rate status: `~/.config/arc-forge-tools/xero/rate-limit-cli-status.json`
- Operation lock: `~/.config/arc-forge-tools/xero/operation-lock.json`
- Finance rules: `~/.config/arc-forge-tools/xero/finance-rules.json`
- Snapshots: `~/.config/arc-forge-tools/xero/snapshots/`
- Audit reports: `~/.config/arc-forge-tools/xero/audit/`

Do not commit any of those runtime files.

The token store defaults to encrypted-at-rest mode when Python `cryptography` is
available. Existing plaintext token files are readable and migrate to encrypted
format on the next write. Use `extensions/xero/connector/cli/xero auth status` to confirm
`token_store_encrypted: true`.

## Status Checks

```bash
extensions/xero/connector/cli/xero doctor
extensions/xero/connector/scripts/validate-xero
extensions/xero/connector/cli/xero doctor --strict
extensions/xero/connector/cli/xero-smoke
extensions/xero/connector/cli/xero auth status
extensions/xero/connector/cli/xero auth app-config
extensions/xero/connector/cli/xero auth migrate-store
extensions/xero/connector/cli/xero rate status
extensions/xero/connector/cli/xero rate status --include-cli
extensions/xero/connector/cli/xero lock status
extensions/xero/connector/cli/xero rules validate
extensions/xero/connector/cli/xero audit list-apply
```

`doctor` does not call Xero. It checks local runtime dependencies, plugin files,
MCP wrapper availability, token-store encryption, OAuth app setup, OAuth token
presence, active tenant selection, finance-rules initialization, and local
rate-limit status.

`validate-xero` runs the no-network connector gate: unit tests, installer
syntax, doctor, OAuth app-config, rate/lock status, finance-rule template
validation, MCP wrapper checks, MCP protocol smoke, plugin validation,
architecture coverage, and official-doc freshness. It
does not start OAuth, automate browser login, or call Xero APIs. Check `ok`, `summary` and
`failed` for gate results. The command keeps local paths, account details
and subprocess output out of its report. Before login, `auth_ready` can
be false even when the local checks pass.

Use `extensions/xero/connector/scripts/validate-xero --release` for a distributable plugin
gate. It keeps the normal no-network checks and additionally requires that
`extensions/xero/oauth-app.json` does not exist: a release bundles no Xero
client ID, because each customer configures their own Xero app.

## Live Validation

Use `validate-xero --live-api` after the user has completed `xero auth login`
and selected a tenant. It runs the no-network connector gate first, then
delegates to `xero-smoke --live-api` for live read-only CLI and MCP proof. It
never starts OAuth or login itself.

```bash
extensions/xero/connector/scripts/validate-xero --live-api
```

Use `xero-smoke` directly only when you want just the smoke artifact without the
full validator envelope:

```bash
extensions/xero/connector/cli/xero-smoke --live-api
```

The report is written under
`~/.config/arc-forge-tools/xero/smoke/` by default and includes local readiness,
MCP wrapper checks, live read-only CLI API smoke results, a live read-only MCP
tool call through `xero-mcp-local live-smoke`. The MCP live smoke invokes
`list-organisation-details` by default, so it proves the patched official MCP
server can obtain a fresh access token from the local token provider and use the
selected tenant.
