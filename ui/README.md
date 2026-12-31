# Arc Forge console

Sign in to see the OpenClaw agents you can use. The console also lets you manage your team, view bills and ask for help.

## Try a build

Use Node.js 22. From this folder, run the commands below.

~~~sh
corepack enable
pnpm install --frozen-lockfile
pnpm build
pnpm build:worker
~~~

The last command checks the server code without sending it to a live service.

## Run the tests

Choose **Console** in **Actions** and select **Run workflow**. The tests use a temporary database and a test email inbox. They check sign-in on a phone and a desktop, page behavior and how the app saves data.

This copy uses sample accounts. Release checks for the live settings and the final package run separately.
