# Fergus by Arc Forge

Community Fergus integration for OpenClaw. Independently developed by Arc Forge Labs; not affiliated with or endorsed by Fergus.

## Package

- Package: `@arcforgelabs/openclaw-fergus`
- Native plugin ID: `arcforgelabs-fergus`
- Skill: `fergus`; tools: `fergus_*`
- Company Personal Access Token (PAT); official REST at `https://api.fergus.com`
- Requires OpenClaw 2026.9.3 or newer. No upper bound; newer Gateways stay loadable.

## Install

Install **Fergus by Arc Forge** from ClawHub in OpenClaw. The plugin can be
installed before its credentials are ready.

1. Create a company Personal Access Token (PAT) in Fergus account settings.
2. In OpenClaw, open **Settings → Secrets** and save the PAT in the protected
   store. If it is already there, reuse the entry.
3. On a Gateway that offers a stored-secret selector for this plugin, open
   **Fergus by Arc Forge → Configuration** and link the stored PAT under
   **Fergus Personal Access Token**. If the selector is not available, ask the
   Gateway operator to link the saved entry. Do not paste the PAT into
   plugin configuration, chat, or shell history.
4. Run the read-only `fergus_status` check. Do not create live jobs, quotes, or
   files as a smoke test.

The PAT is the only setting needed to connect. Leave **Company ID**,
**Max requests per minute**, and **Timezone** at their defaults unless you need
to change them. Hosts that support plugin Settings groups show these under
**Advanced**.

Attachment uploads accept `fileBase64`, `fileName`, and optional `mimeType`.
The plugin deliberately does not accept host file paths; callers must supply
the bytes they intend to upload.

## Tool availability

Fergus tools opt into OpenClaw's `coding` and `full` tool profiles. Explicit
operator allowlists and deny rules still win. If an older package or a narrower
profile hides the tools, grant the plugin once instead of copying every current
tool name:

```json5
{
  tools: {
    profile: "coding",
    alsoAllow: ["arcforgelabs-fergus"],
  },
}
```

For a single agent, put the same `alsoAllow` entry under that agent's `tools`
block. Sandboxed sessions have an independent gate; add
`arcforgelabs-fergus` to `tools.sandbox.tools.alsoAllow` when sandboxing is
enabled. Start a fresh session and prove availability with the read-only
`fergus_status` tool after changing policy.

## Rate limit

Fergus allows 100 requests per minute per company, shared across tokens and
endpoints. This plugin queues locally at 80/min by default, honours
`x-ratelimit-*` / `retry-after`, retries GET 429 once, and never auto-retries writes.

## CLI

```sh
node lib/cli.js --help
node lib/cli.js jobs '{"action":"list","pageSize":5}'
```

The CLI reads `FERGUS_API_TOKEN` and optional `FERGUS_COMPANY_ID`,
`FERGUS_MAX_REQUESTS_PER_MINUTE`, `FERGUS_TIMEZONE` from the environment.
No credentials on argv. JSON stdout only.

## Account context

Only `skills/fergus/ACCOUNT.template.md` ships. A populated profile belongs
outside the installed package. No client workflows are seeded.

## Development

Maintain this plugin in Platform Core beside HubSpot. Use the supported
`openclaw/plugin-sdk/plugin-entry` API and keep the checked-in manifest in
step with the registered tools and config schema. The tools read the current
Gateway configuration, so a PAT added or rotated in Settings can take effect
when the Gateway refreshes its resolved config.

Keep the package ID and tool names stable. Verify live
authentication with `fergus_status`, never a customer write.

Run `npm ci`, `npm test` and `npm run build` with Node 24. The build
records the commit, SDK, source and compiled file hashes. The [release
workflow](../README.md) checks the receipt before packing the compiled code.

## Scope

Full official OpenAPI surface except `POST /disconnect` (omitted from tools).
Hard vendor gaps: in-app chat/SMS, Health & Safety module, invoice/time writes,
favourites writes, webhooks. See the bundled skill.
