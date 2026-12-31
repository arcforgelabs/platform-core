# OpenClaw plugins

Plugins let your agent work with tools such as HubSpot, Fergus and Bitwarden. The [plugin tests](../.github/workflows/extensions.yml) use sample data. The Bitwarden test checks what happens when you allow or deny a sign-in.

To test one plugin, open its folder and run these commands with Node 24.

~~~sh
npm ci --no-audit --no-fund
npm test
npm run build --if-present
~~~

## Plugin support

Field is retired. Its last source is available in [Git history](https://github.com/arcforgelabs/platform-core/tree/1f2eb8c281ab1912d589f693f5b6908c40797a56/extensions/field).

Deputy is dormant. We keep its source and lockfile for future use and leave it
out of routine builds. Before reactivating it, update its dependencies, review
the remaining Dependabot alerts, run the commands above and restore Deputy
to the plugin workflow. Require a passing build before publishing a package.

## Refresh the OpenClaw development SDK

From the repository root, run `python3 extensions/refresh-openclaw.py 2026.12.24`
with Node 24 and npm 11. Substitute the stable version you want to test.
The command updates the development pin, build metadata and lockfiles for
Bitwarden, Connector, Fergus, Flow and HubSpot. It keeps the minimum host
versions unchanged. Artifact Review requires an exact host version and
needs a separate compatibility review before its SDK changes.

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
