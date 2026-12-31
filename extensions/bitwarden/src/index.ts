import { Type } from "typebox";
import { defineToolPlugin, toolPluginMetadataSymbol } from "openclaw/plugin-sdk/tool-plugin";
import { approvalFor, type ApprovalMemory } from "./approval.js";
import { resolveConfig, type BitwardenAutofillConfig } from "./config.js";
import { fillLogin } from "./fill.js";
import { createSource, type LoginSource } from "./source.js";

const secretRef = Type.Object({ source: Type.Union([Type.Literal("env"), Type.Literal("file"), Type.Literal("exec"), Type.Literal("store")]), provider: Type.String(), id: Type.String() }, { additionalProperties: false });
const secret = (description: string) => Type.Optional(Type.Union([Type.String({ minLength: 1 }), secretRef], { description }));

const configSchema = Type.Object({
  mode: Type.Optional(Type.Union([Type.Literal("agent-access"), Type.Literal("member")], { description: "agent-access (default): the owner approves each login in Bitwarden Agent Access. member: the claw's own Bitwarden member reads a shared collection, for unattended jobs." })),
  approval: Type.Optional(Type.Union([Type.Literal("ask"), Type.Literal("off")], { description: "ask: show an Approve or Deny card in OpenClaw before each fill. Default ask in member mode, off in agent-access mode (Agent Access asks itself)." })),
  cdpUrl: Type.Optional(Type.String({ description: "DevTools address of the managed browser profile. Loopback only. Default http://127.0.0.1:18800." })),
  agentAccess: Type.Optional(Type.Object({
    command: Type.Optional(Type.String({ description: "Path of the aac command. Default aac." })),
    relayUrl: Type.Optional(Type.String({ pattern: "^wss://", description: "Optional Agent Access relay. Default is the aac default." })),
  }, { additionalProperties: false })),
  member: Type.Optional(Type.Object({
    command: Type.Optional(Type.String({ description: "Path of the bw command. Default bw." })),
    serverUrl: Type.Optional(Type.String({ pattern: "^https://", description: "Bitwarden server for a self-hosted or EU vault." })),
    clientId: secret("The claw member's personal API key client_id. Use a SecretRef."),
    clientSecret: secret("The claw member's personal API key client_secret. Use a SecretRef."),
    masterPassword: secret("The claw member's master password. Use a SecretRef."),
  }, { additionalProperties: false })),
}, { additionalProperties: false });

const parameters = Type.Object({
  site: Type.String({ minLength: 1, description: "The site you expect the tab to be on, for example example.com. The fill stops if the tab is on another site." }),
  targetId: Type.Optional(Type.String({ description: "The browser tab id. Needed when more than one tab is open." })),
  usernameSelector: Type.Optional(Type.String({ description: "CSS selector of the username field, when the plugin cannot find it." })),
  passwordSelector: Type.Optional(Type.String({ description: "CSS selector of the password field, when the plugin cannot find it." })),
}, { additionalProperties: false });

/** One source for each resolved config, so the member session stays unlocked between fills. */
const sources = new Map<string, LoginSource>();
function sourceFor(cfg: ReturnType<typeof resolveConfig>): LoginSource {
  const key = JSON.stringify(cfg);
  let s = sources.get(key);
  if (!s) { sources.clear(); s = createSource(cfg); sources.set(key, s); }
  return s;
}

const entry = defineToolPlugin({
  id: "arcforgelabs-bitwarden-autofill",
  name: "Bitwarden Autofill by Arc Forge",
  description: "Community plugin: the agent signs in to a website with a Bitwarden login and never sees the password. Arc Forge Labs maintains it. This plugin is not affiliated with or endorsed by Bitwarden, Inc.",
  configSchema,
  tools: (tool) => [tool({
    name: "bitwarden_autofill",
    label: "Bitwarden Autofill",
    description: "Sign in on the open browser tab with the Bitwarden login for that site. The plugin types the username and password into the page. You never get the values. Open the sign-in page first, then call this tool, then press the sign-in button yourself.",
    parameters,
    async execute(p, c, context) {
      context.signal?.throwIfAborted();
      let cfg: ReturnType<typeof resolveConfig>;
      try { cfg = resolveConfig(c as BitwardenAutofillConfig); }
      catch (e) { return { data: { status: "refused", reason: "config", message: e instanceof Error ? e.message : "The plugin config is not valid." } }; }
      return { data: await fillLogin(p as any, { source: sourceFor(cfg), cdpUrl: cfg.cdpUrl }, context.signal) };
    },
  })],
});

type Api = Parameters<typeof entry.register>[0];
const ID = "arcforgelabs-bitwarden-autofill";
function pluginConfig(api: Api): BitwardenAutofillConfig {
  const current = (api.runtime?.config?.current?.() ?? api.config) as any;
  return (current?.plugins?.entries?.[ID]?.config ?? api.pluginConfig ?? {}) as BitwardenAutofillConfig;
}
/** Sites the person chose "allow always" for. In memory only: a Gateway restart asks again. */
const remembered: ApprovalMemory = new Set();
const plugin: typeof entry = { ...entry, register(api: Api) {
  entry.register(api);
  (api as any).on("before_tool_call", async (event: { toolName?: string; params?: Record<string, unknown> }) => {
    if (event.toolName !== "bitwarden_autofill") return;
    return approvalFor(pluginConfig(api), event.params ?? {}, remembered);
  });
} } as typeof entry;
Object.defineProperty(plugin, toolPluginMetadataSymbol, { value: (entry as any)[toolPluginMetadataSymbol], enumerable: false });
export default plugin;
