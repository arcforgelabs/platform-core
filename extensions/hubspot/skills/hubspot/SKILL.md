---
name: hubspot
description: "Operate HubSpot CRM through native OpenClaw hs_* tools: contacts, companies, deals, tickets, activities, lists, workflows."
---

# HubSpot by Arc Forge

Community plugin for HubSpot CRM. Arc Forge Labs maintains it. This plugin is
not affiliated with or endorsed by HubSpot, Inc.

Use this plugin to operate **one** HubSpot portal through native `hs_*` tools.

## Agent path

In OpenClaw agent sessions, call the native tools. Do **not** exec the bundled
`hubspot` CLI. Do **not** ask for tokens in chat. Do **not** paste SecretRef
objects, env vars, or private-app keys into tool arguments.

If `hs_*` tools are missing from the session:

1. Confirm the plugin is installed and enabled (`openclaw plugins inspect arcforgelabs-hubspot`).
2. `tools.profile: coding` and `messaging` do **not** include plugin tools unless
   this package declares `toolMetadata.profiles` (0.1.2+) **or** the operator
   adds `arcforgelabs-hubspot` (or `group:plugins`) to `tools.alsoAllow`.
3. Start a new session after that config change. Restart the Gateway only when
   it is still running a pre-install plugin snapshot.

A missing skill with `description is required` means the bundled SKILL.md lost
its YAML frontmatter. Do not invent a personal HubSpot skill or mix CLI/SecretRef
workarounds; repair this package.

## Configuration

Set `plugins.entries.arcforgelabs-hubspot.config.accessToken` to a host-managed
SecretRef. One-shot Gateway installs use the protected store:
`{"source":"store","provider":"default","id":"HUBSPOT_TOKEN"}`.
`env`/`file`/`exec` remain valid. A schema that omits `store` is a release blocker.
`portalId` is optional and `timezone` is optional with no regional default.

A private app intended for the full toolset generally needs `crm.objects.contacts.read/write`,
`crm.objects.companies.read/write`, `crm.objects.deals.read/write`,
`crm.objects.custom.read/write`, `crm.objects.owners.read`, `crm.schemas.contacts.read/write`,
`crm.schemas.companies.read/write`, `crm.schemas.deals.read/write`, `crm.schemas.custom.read/write`,
`crm.lists.read/write`, and `automation.workflows.read` plus the current contact enrollment scope.
HubSpot may vary scope names by account and API generation; grant only the scopes your operator needs.

## Account context

Public packages contain a blank template only, never a customer profile.
If account-specific guidance is wanted, copy `ACCOUNT.template.md` beside this
skill to a private, operator-selected workspace file (for example
`hubspot-account.md`). Never overwrite an existing profile. Record its portal ID
and verify it matches live `hs_status` before using mappings or rules.
Do not discover or load other customers' profiles. Fill only facts observed in
tools or confirmed by the operator; unknowns stay blank.

Profiles may contain stable pipeline/property mappings and business conventions.
Credentials remain in the host credential store; customer records remain in
HubSpot. Do not store either in profiles. Profiles are outside the installed
plugin and survive plugin upgrades. No profile is necessary for generic help.
Discover live IDs instead of guessing.

## Tools

| Tool | Use for |
| --- | --- |
| `hs_status` | Connectivity and portal timezone |
| `hs_contacts` | search / list / get / create / update / archive |
| `hs_companies` | search / list / get / create / update / archive |
| `hs_deals` | search / list / get / create / update / archive |
| `hs_tickets` | search / list / get / create / update / archive |
| `hs_notes` | notes |
| `hs_tasks` | tasks, including complete |
| `hs_emails` | logged emails |
| `hs_calls` | calls |
| `hs_call_transcript` | one call with its links, HubSpot's call recap, and its transcript when HubSpot gives one |
| `hs_meetings` | meetings |
| `hs_associations` | list / create / delete; without `associationTypeId` it picks the right link type, or HubSpot's default link |
| `hs_pipelines` | list / get / create |
| `hs_properties` | list / get / create |
| `hs_owners` | list / get |
| `hs_lists` | lists and memberships; for `list`, pass `nextAfter` from the last page as `after` |
| `hs_workflows` | list / enroll / unenroll |
| `hs_objects` | custom-object escape hatch (`objectType` required) |

There is no generic HTTP tool. Do not try to hit arbitrary URLs.

## Operating rules

- Search indexes can lag: confirm important results with get-by-id.
- Creating deals is not upsert. Search first.
- Contacts can be upserted by email with create plus `idProperty`, or by search then update.
- Writes are live when invoked. Use fictional records such as `Alex Example`
  and `Acme Landscaping` in documentation and tests; never put customer data in
  this package.

## Correct formats

These are HubSpot API rules. Follow them to avoid refused (HTTP 400) writes.

- **Record ids and owners.** Ids are digit strings. `hubspot_owner_id` is an
  owner id from `hs_owners`, not a user id or an email.
- **Dates.** `hs_timestamp`, `closedate` and meeting times take Unix
  milliseconds as a string, or ISO 8601 in UTC (`2026-11-26T06:30:00Z`).
  Convert the portal's local time (`hs_status` timezone) to UTC first.
- **Tasks** (`hs_tasks`): `subject`, `body`, and the due date in `timestamp`
  (or `properties.hs_timestamp`). Properties: `hs_task_status` is
  `NOT_STARTED`, `IN_PROGRESS`, `WAITING`, `COMPLETED` or `DEFERRED`;
  `hs_task_priority` is `LOW`, `MEDIUM` or `HIGH`; `hs_task_type` is `CALL`,
  `EMAIL` or `TODO`. Give `contactId`, `companyId` and `dealId` on create to
  link the task in the same call.
- **Notes** (`hs_notes`): `body` is the note text (HubSpot keeps it as HTML).
  The same `contactId` / `companyId` / `dealId` links apply.
- **Meetings** (`hs_meetings`): `hs_meeting_title`, `hs_meeting_start_time`,
  `hs_meeting_end_time`, `hs_meeting_outcome` (`SCHEDULED`, `COMPLETED`,
  `RESCHEDULED`, `NO_SHOW`, `CANCELED`). A meeting made here is a CRM record
  only: it sends no invite.
- **Emails** (`hs_emails`): logs an email on the record. It never sends one.
- **Calls** (`hs_calls`): `hs_call_disposition` (the outcome) is an id, not a
  word. Read its options with `hs_properties` before you set it.
- **Deals** (`hs_deals`): `pipeline` and `dealstage` take ids, not labels.
  Read them with `hs_pipelines` (`objectType: "deals"`). Search before you
  create: create is not an upsert.
- **Choice properties.** For any dropdown property, read the allowed values
  with `hs_properties` `get`. Never guess a value from its label.
- **Links** (`hs_associations`): leave out `associationTypeId` and the tool
  picks the right type (task to contact 204, company 192, deal 216; note 202,
  190, 214; call 194, 182, 206; email 198, 186, 210; meeting 200, 188, 212).
  The tool sends HubSpot's own format; do not build the request body.
- **Search.** Filters in one `filterGroups` entry are AND; separate groups are
  OR. At most 5 groups and 6 filters in each. Dates in filters are
  milliseconds. One page holds at most 200 records; use `after` for the next.
- **Limits.** HTTP 429 means too many requests: wait about 10 seconds and try
  once more. HTTP 403 means the app lacks a permission (scope): report it and
  do not retry.

## Walk the portal

Do this once in a new HubSpot account, and again when a write is refused.
Write what you find to the account profile (see Account context). Read only;
change nothing.

1. `hs_status`: portal id and timezone.
2. `hs_owners` list: owner ids and names.
3. `hs_pipelines` for `deals` (and `tickets`): pipeline and stage ids and labels.
4. `hs_properties` get on `calls` `hs_call_disposition`, `tasks` `hs_task_type`
   and `meetings` `hs_meeting_outcome`: the values this portal allows.
5. `hs_properties` list on `deals` and `contacts`: note any custom fields the
   business fills in.
6. One read of each tool you will use (a contact, a deal, a call, a meeting,
   a task). A 403 names a missing permission.
7. Report what you can do by yourself, what is refused, and the ids you found.

## CLI

The bundled CLI uses the same operations as native tools:
`node <plugin-root>/lib/cli.js contacts '{"action":"search","query":"Alex Example"}'`.
Use `--help` for groups. It accepts `HUBSPOT_TOKEN`, optional `HUBSPOT_PORTAL_ID`,
and optional `HUBSPOT_TIMEZONE` from an operator-configured environment. Never
pass tokens in command arguments or ask for them in chat. Do not copy credentials
out of a host store merely to use the CLI; use native tools when the host owns
the token.
