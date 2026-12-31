# HubSpot by Arc Forge

Community plugin for HubSpot CRM. Arc Forge Labs maintains it. This plugin is not affiliated with or endorsed by HubSpot, Inc.

`openclaw plugins install` copies the package. It does **not** accept a SecretRef
object, JSON token, or `--config` flag. Noninteractive installs from this GitHub
path require `--force` and `--accept-capabilities`. Wire the token afterwards
with SecretRef builder mode — never as a positional string.

```sh
export OPENCLAW_CONFIG_PATH=/path/to/openclaw.json5
openclaw plugins install /absolute/path/to/package \
  --force --accept-capabilities --acknowledge-install-policy-warning
openclaw config set plugins.entries.arcforgelabs-hubspot.config.accessToken \
  --ref-source store --ref-provider default --ref-id HUBSPOT_TOKEN
openclaw plugins enable arcforgelabs-hubspot --accept-capabilities
```

Collect `HUBSPOT_TOKEN` with the Gateway protected acceptor (`source: store`,
host `api.hubapi.com`) before `config set`. `env`/`file`/`exec` remain valid
schema sources. A schema that omits `store` is a release blocker.

From 0.1.2 the packaged tools join the `coding` and `messaging` profiles. Older
installs, or a host that still uses a restrictive `tools.allow` list, must add
the plugin id (not seventeen tool names) to `tools.alsoAllow`:

```sh
openclaw config set tools.alsoAllow --strict-json '["arcforgelabs-hubspot"]'
```

If `alsoAllow` already has values, merge `arcforgelabs-hubspot` into that array;
do not replace unrelated entries. Restart the Gateway only when it is still
running a pre-install plugin snapshot. Verify with native `hs_status`. Agent
sessions must call `hs_*` tools; do not exec the CLI or paste SecretRefs into chat.

The optional `portalId` pins operator context and `timezone` is validated when supplied; no regional
timezone is assumed. The CLI is an operator module backed by the same implementation, not the agent path:

```sh
node lib/cli.js --help
node lib/cli.js contacts '{"action":"search","query":"Alex Example"}'
```

CLI environment: `HUBSPOT_TOKEN` (required), optional `HUBSPOT_PORTAL_ID` and `HUBSPOT_TIMEZONE`.
Never pass credentials as arguments. Only the blank `ACCOUNT.template.md` ships; populated account
profiles belong in a private authorised workspace.

## Call follow-up webhook (0.1.3+)

With `webhook` configured, the plugin serves `POST /hubspot/webhook` on the
Gateway (`auth: "plugin"`). It accepts only requests that carry a valid HubSpot
v3 signature (`X-HubSpot-Signature-v3`, HMAC-SHA256 of method, URI, body and
timestamp, keyed by the app's client secret) no older than 5 minutes, and only
call (`0-48`) and note (`0-46`) events for the configured `portalId`. It
stores each matching record in OpenClaw’s durable ingress queue before
returning HTTP 200. If admission fails, HTTP 503 asks HubSpot to retry.

Open **Automations → HubSpot** to inspect runs. The plugin creates one
event automation for the configured agent and portal. Each call or note
gets an isolated run. A busy automation leaves the next record queued.
The run uses the bundled `hubspot-inbound-triage` skill and records its
result in run history with chat delivery disabled.

```json5
webhook: {
  clientSecret: { source: "store", provider: "default", id: "HUBSPOT_WEBHOOK_SECRET" },
  publicUrl: "https://<box>-hooks.example.com", // the origin HubSpot calls
  agentId: "<agent id>",
  // Optional: the call-to-tasks prompt each turn follows. Leave it out to use
  // the built-in prompt (DEFAULT_FOLLOW_UP_PROMPT in src/webhook.ts).
  followUpPrompt: "<your prompt>",
}
```

Webhook processing requires the Gateway’s version 2 service scheduler,
event automations and durable ingress APIs (tested with OpenClaw
`2026.11.10-beta.1`). The plugin has no direct-chat fallback. Existing
HubSpot conversations keep their history. The legacy `webhook.category`
setting is accepted for compatibility and has no effect on native runs.

- Pause the automation to hold work. Signed events continue to queue.
  Resume the same job to process them. To stop new intake, set
  `webhook.wakeOn` to `[]`.
- A restart reuses the existing job, including its paused state. Keep
  the agent and portal fixed while work is pending. Replacing the job
  retires its old queue entries. Inspect failed ingress records before
  changing the binding. Startup recreates a missing job when configured.
- Retries with the same event identifiers for a record are deduplicated.
  Completed queue entries are retained for seven days. After transfer
  the automation owns the outcome. Check failed runs before retrying
  work that may have already written HubSpot tasks.
- Set instructions in `webhook.followUpPrompt`. Service startup syncs the
  configured prompt to the automation. The signed event supplies the
  record type and ID.

The prompt is a guiding prompt to workshop, kept apart from the skills. The
`hubspot` skill holds the fixed HubSpot formats and the portal walk; the
business's own workflows belong in Knowledge, not in the package.

In the HubSpot private app: Webhooks, target URL `<publicUrl>/hubspot/webhook`,
subscriptions Calls (created; property change `hs_call_summary`,
`hs_call_body`, `hs_call_has_transcript`) and Notes (created). The app sends
all of them; the plugin setting `webhook.wakeOn` (Control UI: Plugins >
HubSpot > "Events that wake the agent") picks which ones start a follow-up,
so a change needs no release or app upload. Unset, it wakes on
`call.hs_call_summary` (HubSpot's AI summary is ready) and `note.creation`;
an empty list wakes on nothing. Other events are dropped after the signature
check. The app's client secret goes in the store
as `HUBSPOT_WEBHOOK_SECRET`; its access token as `HUBSPOT_TOKEN`. Scopes for
the follow-up: contacts, companies, deals and tickets read/write (engagements
use the contacts scopes), `crm.objects.owners.read`, and
`crm.extensions_calling_transcripts.read` for call transcripts.

The tools perform live writes when invoked. Reads retry bounded 429/5xx responses; writes do not auto-retry.
No customer write is used as a release test. The CRM tools require OpenClaw 2026.9.3 or newer. See the additional webhook requirements above.

## HubSpot API version

The tools call HubSpot's dated API version `2026-09` (`V` in `src/operations.ts`).
HubSpot ends support for numbered v4 paths on 30 March 2027 and for v1 to v3 in
September 2027. Workflows (`hs_workflows`) stay on `/automation/v4/flows` until
HubSpot ships a stable dated flows path (2027-03 is beta). A test fails on any
other numbered path. Lists use the dated search (`POST /crm/lists/2026-09/search`)
for `list`, with `after` as the numeric offset. Version `2026-09` applies the
portal's own field rules on writes, so a write can return HTTP 400 with
`MISSING_CONDITIONAL_REQUIRED_PROPERTY`.

## Development

```sh
npm install
npm test
npm run build
```

`openclaw.plugin.json` is written by hand. `src/index.test.ts` fails when its tool list,
id or config keys differ from the entry. The entry uses `openclaw/plugin-sdk/plugin-entry`,
not the deprecated `openclaw/plugin-sdk/tool-plugin`, because it also serves the webhook route.
