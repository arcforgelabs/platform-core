# Maintenance

Check for plugin updates and approve them in chat.

Install the plugin on a trusted OpenClaw gateway with Node 24 or later and OpenClaw 2026.12.22 or later.

```sh
openclaw plugins install clawhub:@arcforgelabs/agent-maintenance
```

Enable `agent-maintenance` in your plugin policy and reload the gateway if prompted. The gateway service must be able to run its own `openclaw` CLI and reach the public npm and ClawHub registries. Keep the agent sandbox enabled. The agent needs no terminal or elevated access.

## Check and review

Ask “Which plugins have updates?” The bundled Maintenance skill uses the read-only `agent_maintenance` tool. An authenticated channel owner or gateway administrator can also send these messages directly.

1. Send `/pluginupdates` to list installed plugins.
2. Send `/pluginupdates review <id>` with an installed plugin ID. Check the publisher, source, versions, integrity and permissions. Updating pins the exact selected release.
3. Send the displayed approve or cancel command in the same conversation. Only the person who requested the review can use it. A new review replaces the old one. Plans expire after five minutes, on use or on gateway reload.
4. Wait for the final result before retrying. If it is missing, check the installed version and gateway health. A disabled plugin stays disabled. Activation may require an operator to restart the gateway.

## Access and limits

This plugin runs trusted code on the gateway. It reads installation records, runs OpenClaw update previews and checks public package metadata. On approval it asks the native installer to update one installed npm or ClawHub plugin. It sends the outcome to the originating chat and logs the actor, package, version, integrity and result on the gateway. It cannot grant additional permissions. Review new capabilities separately.

Bundled plugins follow OpenClaw releases. Local installs, private registries and ambiguous records need operator review. Maintenance does not install new packages, repair plugins or update OpenClaw itself.
