# Arc Forge Platform Core

Build and test Arc Forge software on standard GitHub-hosted Linux runners.

## Linux desktop

[Build and test the Linux desktop](components/openclaw-linux-desktop/README.md) from pinned OpenClaw source. The workflow runs the installed application against local browser and gateway fixtures.

## Scope

A successful run verifies the source at that commit. Releases, signing, customer configuration and deployment approvals are handled separately.

## Tool shelf

[Run the Ansible installation tests](components/tool-shelf/README.md) with synthetic tools in a temporary directory. Three jobs check that updates switch cleanly between complete sets of files.
