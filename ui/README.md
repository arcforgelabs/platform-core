# Arc Forge console

Sign in to see the OpenClaw agents you can use. The console also lets you manage your team, view bills and ask for help.

## Try a build

Use Node.js 22. From this folder, run the commands below.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm build
pnpm build:worker
```

The last command checks the server code without sending it to a live service.

## Run the tests

Choose **Console** in **Actions** and select **Run workflow**. The tests use a temporary database and a test email inbox. They check sign-in on a phone and a desktop, page behavior and how the app saves data.

This copy uses sample accounts. Release checks for the live settings and the final package run separately.

## Worker installation identifiers

The public build uses examples in `worker/installation-values.ts`. Keep a
separate copy of that file in each consuming repository. Import
`worker/installation.ts` and `worker/installation.test.ts` with the shared
Worker code. The Worker checks the identifiers at startup.

Use the existing installation’s account, diagnostics and sandbox identifiers.
The diagnostics identifier must match the original database policies and
invitation text. Changing it in an existing installation requires a separate
migration. Keep credentials and customer records out of this file.
