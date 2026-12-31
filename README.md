# Arc Forge Platform Core

[Arc Forge](https://arcforge.au) helps you run OpenClaw agents. You choose
which tools each agent can use and when it must ask first. For example, an
agent can look up a customer and ask before it changes their details.

Core is where we build and test the shared code for the console, plugins and
Linux app. Other projects choose which version of Core to use.

## Try the console on your computer

[Open the local preview guide](ui/README.md#try-the-console-locally).
It shows how to start the console with sample data. You can skip sign-in.
Choose **People**, then **Invite**. Try a made-up email address.
The preview sends no email. Reload the page to clear the invite.

## Explore the code

| What you want to do | Where to start |
| --- | --- |
| See your agents, manage your team or view bills | [Console](ui/) |
| Give an agent tools such as Fergus, HubSpot or Bitwarden | [Plugins](extensions/) |
| Build the Ubuntu app and switch between connections | [Linux desktop](components/openclaw-linux-desktop/) |

A gateway runs your agents. You can also try these checks on a test machine.

- [Gateway setup](components/gateway-setup/) checks that updates keep your settings.
- [Gateway behavior](components/gateway-checks/) checks chat history, usage and storage.
- [Tool shelf](components/tool-shelf/) checks that agents can use the old tools until an update finishes.
- [Connector package](components/connector-package/) checks how the Cloudflare connector installs on Ubuntu.
- [OpenBao](components/openbao-tests/) stores keys. Its tests check that it can restart safely.

## Change shared code

Start with [the contribution guide](CONTRIBUTING.md). Use sample data.
GitHub runs checks for the files you change. A passing test does not update
a running agent. [Publishing a plugin](extensions/README.md#update-an-existing-clawhub-plugin)
is a separate step.
