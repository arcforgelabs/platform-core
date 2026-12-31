# Arc Forge console

Use the console to find your agents, invite people to your team, check bills and ask for help.

## Try the console locally

You need Node.js 22. Open a terminal in the `ui` folder. Run these commands the first time.

```sh
corepack pnpm install --frozen-lockfile
node scripts/stage.mjs
```

Open [the sample console](http://127.0.0.1:5173/agents) on the same computer. You can skip sign-in. Choose **People**, then **Invite**. Enter a made-up email such as `alex@example.com` and choose **Preview invite**. No email goes out. Reload the page to clear the invite.

This preview uses sample data. It does not start a server for real accounts, send payments or run agents. Use the same preview command next time. Press **Ctrl+C** to stop it. If port 5173 is busy, close the other preview first.

## Check a build

From the same folder, run these commands.

```sh
corepack pnpm build
corepack pnpm build:worker
```

The second command checks the server build without sending it to a live service.

## Run the tests

In GitHub, open **Actions**, choose **Console** and select **Run workflow**. The tests use a temporary database and a test inbox. They check sign-in on phone and desktop screens, how pages work and how the app saves data.

## Keep sample settings separate

The server uses sample IDs from `worker/installation-values.ts`. If you use this code in another project, keep that file with your own settings there. Bring over `worker/installation.ts` and `worker/installation.test.ts` together. The server checks the IDs when it starts.

Keep the existing IDs for accounts, test payments and reports. The ID for reports must also match the database rules and invite text. Changing it requires a database update. Keep passwords and customer records out of the settings file.
