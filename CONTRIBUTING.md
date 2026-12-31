# Contributing to Platform Core

Start here for changes to shared [console](ui/), [plugin](extensions/) and
[Linux desktop](components/openclaw-linux-desktop/) code. Projects that use
these files can pin a reviewed Core commit and import the files they need.

1. Branch from `main`. Describe the problem with a small example that others
   can run. Use made-up accounts, data and settings. Keep customer details,
   credentials and deployment logs out of issues, commits and test output.
2. Change the source and its tests together. If a dependency changes, update
   its manifest and lockfile together. Regenerate router and theme output
   with the workspace tools. For third-party files, preserve the upstream
   notices and verify checksums.
3. Open a pull request. Explain what changed, which tests you ran and whether
   consumers need to add, rename or remove files. Check the relevant
   [workflow results](https://github.com/arcforgelabs/platform-core/actions)
   before merging.

A merge makes a revision available to consumers. Each consumer reviews its
own update and tests its integration before release. Merging here does not
deploy a service or update a running agent.
