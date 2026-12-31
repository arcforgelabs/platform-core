# Maintenance

Ask “Which plugins have updates?” in chat. The agent uses the
`agent_maintenance` tool to check versions. This check makes no changes.

## Set up the plugin

Use a trusted OpenClaw gateway with Node 24 or later and OpenClaw
2026.12.22 or later. The gateway must be able to run the `openclaw` command
and reach the public npm and ClawHub package sites.

```sh
openclaw plugins install clawhub:@arcforgelabs/agent-maintenance
```

Enable `agent-maintenance` in your plugin policy. Reload the gateway if
prompted. Keep the agent sandbox on. The agent needs no terminal or admin
access.

## Check and review

Only a signed-in channel owner or a gateway administrator can use these
commands. Use the same chat for all steps.

1. Send `/pluginupdates` to list installed plugins.
2. Send `/pluginupdates review <id>`. Replace `<id>` with the plugin ID
   from the list.
3. Check the publisher, source, current version, proposed version, package
   integrity and permissions. Review any new permissions separately.
4. Send the exact approve or cancel command shown in chat. Only the person
   who asked for the review can do this.
5. Wait for the result. If it never arrives, check the installed version
   and gateway health before you retry.

The review expires after five minutes, after one use or when the gateway
reloads. A new review replaces the old one.

## What approval does

The plugin runs trusted code on the gateway. It reads install records,
checks public package details and asks OpenClaw to preview updates.
On approval, OpenClaw updates one installed npm or ClawHub plugin to the
exact version you reviewed. A disabled plugin stays disabled. An operator
may need to restart the gateway before the update takes effect.

The plugin reports the result in the same chat. The gateway records who
approved the change, the package, version, integrity and result.

Maintenance cannot grant new permissions, install new plugins, repair
plugins or update OpenClaw itself. Bundled plugins update with OpenClaw.
Ask the operator to review local installs, private package sites and
unclear install records.
