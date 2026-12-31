# OpenClaw plugins

Plugins let your agent work with tools such as HubSpot, Fergus and Bitwarden. The [plugin tests](../.github/workflows/extensions.yml) use sample data. The Bitwarden test checks what happens when you allow or deny a sign-in.

To test one plugin, open its folder and run these commands with Node 24.

~~~sh
npm ci --no-audit --no-fund
npm test
npm run build --if-present
~~~

## Plugin support

Artifact Review is archived. You can [read the last source](https://github.com/arcforgelabs/platform-core/tree/81d6db6abfb4e35a790db8e4270272360c2d6eac/extensions/artifact-review).
It no longer receives builds, dependency updates or releases. Existing installs
and published versions are unchanged.

Field is retired. Its last source is available in [Git history](https://github.com/arcforgelabs/platform-core/tree/1f2eb8c281ab1912d589f693f5b6908c40797a56/extensions/field).

Deputy is dormant. We keep its source and lockfile for future use and leave it
out of routine builds. Before reactivating it, update its dependencies, review
the remaining Dependabot alerts, run the commands above and restore Deputy
to the plugin workflow. Require a passing build before publishing a package.

## Refresh the OpenClaw development SDK

From the repository root, run `python3 extensions/refresh-openclaw.py 2026.12.24`
with Node 24 and npm 11. Substitute the stable version you want to test.
The command updates the development pin, build metadata and lockfiles for
Bitwarden, Connector, Fergus, Flow, HubSpot and Xero. It keeps the minimum host
versions unchanged.

Review the dependency changes together in one pull request. Check the plugin
builds and tests before merging. The command does not publish packages.

Dependabot proposes weekly updates across the active plugin directories in
[its configuration](../.github/dependabot.yml). Keep that list in sync with
the test matrix. For OpenClaw bumps, run the grouped command above before
merging so build metadata stays current. Run each affected build and commit
any regenerated dashboard paths in `openclaw.plugin.json` with the lockfiles.

### WebSocket dependency

The affected plugin projects use npm overrides to select ws 8.23.4 while
OpenClaw pins earlier 8.x versions. These overrides apply to local installs
and CI. They do not update a separately installed gateway. When updating
OpenClaw, remove the override in each project whose lockfile stays on a
patched version without it. Run a clean install, tests and build to verify.

### npm bundled with the development SDK

For OpenClaw 2026.12.24, plugin installs select npm 12.2.3 in place of
12.2.1 to pick up the bundled undici 6.29.1. This applies only to the
SDK dependency. Keep using npm 11 to generate the lockfiles. When updating
the SDK, remove the version-specific override and check the bundled undici
version in each lockfile before merging. Include Deputy when refreshing
its development dependencies separately.

### ClawHub release dependencies

The release tool uses a minimatch override for ignore-walk 8. On a ClawHub
upgrade, remove the override if a clean install still selects a patched
minimatch (11.0.8 or later) without it. Check with
`npm ls --prefix extensions/release minimatch` and verify each package in CI.

## Update an existing ClawHub plugin

Use the [ClawHub workflow](../.github/workflows/clawhub.yml) on Core main.
A merge tests the packages. It never publishes an update.

| Folder | ClawHub package | OpenClaw plugin ID |
| --- | --- | --- |
| fergus | @arcforgelabs/openclaw-fergus | arcforgelabs-fergus |
| hubspot | @arcforgelabs/openclaw-hubspot | arcforgelabs-hubspot |
| local-browser | @arcforgelabs/openclaw-robo-local-browser | arcforgelabs-robo-local-browser |
| maintenance | @arcforgelabs/agent-maintenance | agent-maintenance |
| model-instructions | @arcforgelabs/model-notes | model-instructions |
| xero | @arcforgelabs/openclaw-xero | arcforgelabs-xero |

1. Keep the scoped package name, publisher and plugin ID above. Change the
   version in the package, lockfile and manifests together. Use a new stable
   version higher than the listing's latest version. Keep Xero's calendar
   version in sync with both of its other plugin manifests.
2. Review the PR and the OpenClaw plugins checks. They pack each plugin, verify
   the unpacked files against the receipt and run the ClawHub preview and
   Plugin Inspector. Use only synthetic fixtures. Never add account details,
   customer mappings, OAuth files or tokens.
3. After merge, select **Release a ClawHub plugin** on main. Leave **publish**
   off for a preview. For an update, supply release notes and select **publish**.
   Check the source commit, version and SHA-256 in the run summary before
   approving that artifact. Inspect the unpacked archive privately for customer
   data and secrets. Reject the release if that check is missing. The release job checks the same bytes, attests
   them and waits for ClawHub's result. If interrupted, check the existing
   version and attempt status before retrying.

A package manager must first configure [trusted publishing](https://docs.openclaw.ai/clawhub/publishing)
for each existing listing with repository `arcforgelabs/platform-core`,
workflow `clawhub.yml` and environment `clawhub-release`. Protect that
environment with required reviewers and main-only deployment rules. Disable
admin bypass. Only then set the repository variable
`CLAWHUB_TRUSTED_PUBLISHING` to `enabled`. No stored publisher token is needed.
Remove that variable to pause requests. Withdraw publisher trust to revoke access.

### Existing installations

Run `openclaw plugins inspect <id> --json` first. For an existing ClawHub
install, keep the current ID and use `openclaw plugins update <id>` when
a compatible update is available. A repository move alone needs no reinstall.
For a copied archive, back up its configuration and use
`openclaw plugins install clawhub:<scoped-name>@<version> --force`
to [replace the local install](https://docs.openclaw.ai/cli/plugins/install).
Check that the ID, version, source, settings and enablement match. A managed
load path must be migrated by its operator to avoid loading the plugin twice.
