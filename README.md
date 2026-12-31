# Arc Forge Platform

[Arc Forge](https://arcforge.au) sets up your OpenClaw agents and keeps them running. You choose which tools each agent can use and when it must ask first.

For example, you can let an agent look up a customer and ask you before it makes a change.

## What you can try here

- [Console](ui/) lets you sign in, find your agents and manage your team.
- [Plugins](extensions/) connect your agent to tools such as Fergus, HubSpot and Bitwarden.
- [Gateway setup](components/gateway-setup/) checks that updates keep your settings.
- [Gateway behavior](components/gateway-checks/) checks how agents use chat history and storage.
- [Linux desktop](components/openclaw-linux-desktop/) builds the Ubuntu app and checks that you can switch between connections.
- [Tool shelf](components/tool-shelf/) checks that updates finish before an agent uses the new tools.
- [Connector package](components/connector-package/) checks how the Cloudflare connector installs on Ubuntu.
- [OpenBao](components/openbao-tests/) stores keys. The tests check that it can restart safely.

## Test a change

Open a pull request here. GitHub picks the tests for the files you changed. Use sample accounts and keep private data out of the code, commits and logs.

To run a test by hand, open [Actions](https://github.com/arcforgelabs/platform-core/actions), choose a workflow and select **Run workflow**.

These tests run on temporary machines. They do not update your agents or publish a release.
