# Bitwarden Autofill by Arc Forge

Community OpenClaw plugin. The agent signs in to a website with a Bitwarden
login and never sees the password. Arc Forge Labs maintains it. This plugin is
not affiliated with or endorsed by Bitwarden, Inc.

It copies the shape of the 1Password Agentic Autofill work in OpenClaw
(openclaw/openclaw#191921): the password manager keeps the password, and the
plugin only asks it to fill one sign-in form.

## How a fill works

1. The agent opens the sign-in page in the managed browser profile.
2. The agent calls `bitwarden_autofill` with the site it expects, for example `example.com`.
3. The plugin checks the tab: HTTPS, on that site, and one visible password field.
4. The plugin asks Bitwarden for the one login for that site (see modes below).
5. The plugin checks that the login is saved for that site, then types the
   username and password into the page through the browser's DevTools port
   (`Input.insertText`). It checks the page origin again just before it types.
6. The tool result says only `filled` or `refused` and the reason. It never
   holds the username, the password or a TOTP code.
7. The agent presses the sign-in button itself.

## Approve or Deny card

Before a fill, the plugin can show the stock OpenClaw approval card: "Sign in
to example.com with Bitwarden", with **Allow once**, **Allow always** and
**Deny**. It shows wherever the Gateway shows approvals: the Control UI chat on a
desktop or a phone browser, and chat channels with approval buttons. The card
waits up to 10 minutes. **Allow always** trusts that one site until the Gateway
restarts. Set `approval` to `ask` or `off`. The default is `ask` in member mode
and `off` in agent-access mode, because Agent Access asks by itself.

## Modes

| Mode | Who approves | Use it for |
| --- | --- | --- |
| `agent-access` (default) | The owner, for each login, in [Bitwarden Agent Access](https://github.com/bitwarden/agent-access) (`aac listen` on their computer) | Normal work. The vault key stays on the owner's computer. |
| `member` | Nobody at fill time. The claw has its own Bitwarden member that sees only one shared collection. | Jobs that run when nobody is there. |

Agent Access is an early preview from Bitwarden. Pair the claw with the owner's
`aac listen` first and give the plugin the pairing token in `AAC_TOKEN`.

### Member mode setup

1. Make a Bitwarden member for the claw and share one collection with it.
2. Store its API key and master password with the Gateway secret store, then
   wire them as SecretRefs. Never paste them into chat, git or shell history.

```sh
openclaw config set plugins.entries.arcforgelabs-bitwarden-autofill.config.mode member
for k in clientId clientSecret masterPassword; do
  openclaw config set plugins.entries.arcforgelabs-bitwarden-autofill.config.member.$k \
    --ref-source store --ref-provider default --ref-id BW_CLAW_$k
done
openclaw plugins enable arcforgelabs-bitwarden-autofill --accept-capabilities
```

## Limits and risks

- Fills only HTTPS pages, and only the managed browser on loopback DevTools
  (`cdpUrl`, default `http://127.0.0.1:18800`).
- Two or more logins for one site in member mode is a refusal, not a guess.
- The page can read what it receives, like any sign-in form. A page snapshot
  taken after the fill can hold the typed values (openclaw/openclaw#186692).
  Do not snapshot a filled form.
- TOTP codes are not filled in this version.
- When OpenClaw merges the browser extension host, the fill moves there.

## Check

```sh
npm ci
npm test
npm run build
npm run plugin:validate
```

Real-flow proof, with no real account (needs Docker, Chrome and Node 24):

```sh
e2e/run.sh
```

It starts a throwaway Vaultwarden (a Bitwarden-compatible server) and makes a test account by script. It installs the role's OpenClaw and Bitwarden CLI versions, and installs the plugin with the role's steps. Then it runs one chat turn with a stand-in model and answers the Approve card: Allow once must fill and sign in, and Deny must not run. Last, it searches every gateway file for the test values. CI runs it when the plugin or its role task changes.
