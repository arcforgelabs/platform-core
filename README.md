# Arc Forge Platform

[Arc Forge](https://arcforge.au) sets up your OpenClaw agents and keeps them running. You choose which tools each agent can use and when it must ask first.

For example, you can let an agent look up a customer and ask you before it makes a change.

## What you can try here

- [Console](ui/) lets you sign in, find your agents and manage your team.
- [Plugins](extensions/) connect your agent to tools such as Deputy, HubSpot and Bitwarden.
- [Gateway setup](components/gateway-setup/) checks that updates keep your settings.
- [Linux desktop](components/openclaw-linux-desktop/) builds the Ubuntu app and checks that you can switch between agents.
- [Tool shelf](components/tool-shelf/) checks that updates install all the tools an agent needs before it starts using them.
- [Connector package](components/connector-package/) checks how the Cloudflare connector installs on Ubuntu.
- [OpenBao](components/openbao-tests/) tests how a service that stores keys recovers after a restart.

[See the latest test results](https://github.com/arcforgelabs/platform-core/actions). These tests run on temporary machines. They do not update your agents or publish a release.
