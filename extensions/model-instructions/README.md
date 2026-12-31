# Model Notes

Add instructions for one agent using local Ollama. The provider default comes first. An exact model rule follows it. Switching models recalculates both rules on every turn. Earlier replies can still influence a model. Test changes in fresh chats.

## Setup

Use OpenClaw 2026.12.20 or later. Configure an explicit Ollama provider under `models.providers` with `api` set to `ollama`, an HTTP loopback base URL and a models array with IDs. Auto-discovery alone is insufficient. Review the plugin before enabling it. The prompt hook needs conversation read access and prompt modification. It ignores message contents and only matches the agent, provider and model IDs. The hook never sends data or changes routing.

Set the following entry under `plugins.entries`, using the desired agent ID.

```json
{
  "model-instructions": {
    "enabled": true,
    "hooks": {"allowConversationAccess": true, "allowPromptModification": true},
    "config": {"agentId": "main", "profiles": []}
  }
}
```

Run `node picker.mjs main` from the plugin directory as the gateway operator. The editor uses Node 24 or later and the installed openclaw.mjs entry point. It checks PATH on Linux and the standard npm location on Windows. For custom npm prefixes or a shell wrapper, set OPENCLAW_CLI_ENTRYPOINT to the absolute path of openclaw.mjs. It lists configured models present in the loopback Ollama inventory. Choose a row, type one line, then press Enter at the number prompt and confirm. An empty instruction removes a rule. Offline entries are preserved. To disable all guidance, disable this plugin.

Use only local-only Ollama servers. The editor skips models marked remote, cloud tags and OpenRouter. The hook checks configured IDs without fetching tags. A loopback URL alone cannot establish where inference runs. Keep secrets out of instructions, which can appear in prompts, configuration backups.
