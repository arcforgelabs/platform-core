# Model Notes

Give one agent extra instructions when it uses a local Ollama model.
For example, you could ask the agent to keep replies short.

Each turn, the plugin adds the provider's default instruction first.
It then adds any instruction for the exact model in use. Switching models
changes which instructions apply. Earlier replies can still affect the
answer, so test in a fresh chat.

## Setup

Use OpenClaw 2026.12.20 or later and Node 24 or later. Check that Ollama
runs the model on your computer. A local address alone cannot prove this.

1. Add Ollama under `models.providers`. Set `api` to `ollama`. Set
   `baseUrl` to a loopback address such as `http://127.0.0.1:11434`. Use
   the port Ollama listens on. List the model IDs in `models`. Automatic
   discovery alone will not work.
2. Review the plugin before enabling it. OpenClaw must let it read the
   conversation and change the prompt. The plugin ignores message text.
   It checks the agent, provider and model IDs. It sends no data and
   leaves routing unchanged.
3. Add the entry below under `plugins.entries`. Replace `main` with your
   agent ID. If you already have rules, keep your existing `profiles`.

```json
{
  "model-instructions": {
    "enabled": true,
    "hooks": {"allowConversationAccess": true, "allowPromptModification": true},
    "config": {"agentId": "main", "profiles": []}
  }
}
```

## Edit instructions

Keep passwords and private details out of instructions. They can appear in
prompts and configuration backups.

1. As the gateway operator, open the plugin folder.
2. Run `node picker.mjs main`. Use the same agent ID as in the settings.
3. Enter a row number. Choose the provider default or a specific model.
4. Enter one line of instructions. A blank line removes the selected rule.
5. At the next number prompt, press Enter to finish.
6. Type `yes` to save. Wait for the gateway to reload, then test in a new chat.

The editor lists configured models it finds on the local Ollama server.
It skips remote models, cloud tags and OpenRouter. It keeps rules for
offline models. The plugin checks configured IDs without fetching model
tags. Disable the plugin to stop applying all rules.

## If the editor cannot find OpenClaw

On Linux, the editor searches `PATH`. On Windows, it checks the standard
npm folder. If you use a custom npm folder or a shell wrapper, set
`OPENCLAW_CLI_ENTRYPOINT` to the full path of the installed `openclaw.mjs`.
