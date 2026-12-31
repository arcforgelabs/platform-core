import { registerInventory, type HostAdmission } from "./inventory-registration.js";
import { Type } from "typebox";
import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";
import { tryResolveDefaultAgentId } from "openclaw/plugin-sdk/agent-scope-runtime";
import { createConsoleClient, runTicketAction, type TicketAccess, type TicketParams, type TicketSessionOrigin } from "./tickets.js";
import { EVERY_MS, syncOnce, type Box } from "./service.js";
import { readSessionRevision, registerSupportSession } from "./support-session.js";
import type { BoxConfig } from "./sync.js";
import { registerSupportDrafts } from "./support-drafts.js";

const PLUGIN_ID = "arcforgelabs-connector";
const secretRef = Type.Object({ source: Type.Union([Type.Literal("env"), Type.Literal("file"), Type.Literal("exec"), Type.Literal("store")]), provider: Type.String(), id: Type.String() }, { additionalProperties: false });
const level = Type.Union([Type.Literal("none"), Type.Literal("read"), Type.Literal("write")]);

const configSchema = Type.Object(
  {
    profileCursor: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
    consoleUrl: Type.Optional(Type.String({ pattern: "^https://", description: "The Arc Forge console. Default https://platform.arcforge.au." })),
    accessClientId: Type.Optional(Type.String({ minLength: 1, description: "This box's connector Access service token client ID." })),
    accessClientSecret: Type.Optional(Type.Union([Type.String({ minLength: 1 }), secretRef], { description: "This box's connector Access service token secret. Store it as a SecretRef." })),
    supportDrafts: Type.Optional(Type.Object({
      enabled: Type.Boolean(),
      agent: Type.String({ pattern: "^[bc][0-9a-hjkmnp-tv-z]{5}$" }),
      agentId: Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" }),
    }, { additionalProperties: false })),
    tickets: Type.Optional(
      Type.Object(
        {
          enabled: Type.Optional(Type.Boolean({ description: "Give the agent the support ticket tool. Default off." })),
          limit: Type.Optional(
            Type.Object(
              {
                own: Type.Optional(level),
                for: Type.Optional(level),
                boxes: Type.Optional(Type.Record(Type.String({ pattern: "^[bc][0-9a-hjkmnp-tv-z]{5}$" }), Type.Object({ opened: Type.Optional(level), for: Type.Optional(level) }, { additionalProperties: false }))),
                anyBox: Type.Optional(level),
                account: Type.Optional(level),
              },
              { additionalProperties: false, description: "Give the agent less ticket access than the console allows. The console's limit always applies." },
            ),
          ),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

const params = Type.Object(
  {
    action: Type.Union(["list", "get", "open", "reply", "close", "reopen"].map((a) => Type.Literal(a))),
    id: Type.Optional(Type.String({ description: "The ticket id, for get, reply, close and reopen." })),
    title: Type.Optional(Type.String({ maxLength: 120, description: "A short title, for open." })),
    body: Type.Optional(Type.String({ maxLength: 4000, description: "The details for open, or the reply text. Never include passwords or keys." })),
    forBox: Type.Optional(Type.String({ description: "For open: the box ID the ticket is for. Leave out for this box; 'none' for the whole account." })),
  },
  { additionalProperties: false },
);

type Config = {
  consoleUrl?: string;
  accessClientId?: string;
  accessClientSecret?: unknown;
  tickets?: { enabled?: boolean; limit?: Partial<TicketAccess> };
};

/** The local limit with each level filled in; none where the user left a field out. */
function fullLimit(l: Partial<TicketAccess> | undefined): TicketAccess | undefined {
  if (!l) return undefined;
  const boxes: TicketAccess["boxes"] = {};
  for (const [id, b] of Object.entries(l.boxes ?? {})) boxes[id] = { opened: b?.opened ?? "none", for: b?.for ?? "none" };
  return { own: l.own ?? "none", for: l.for ?? "none", boxes, anyBox: l.anyBox ?? "none", account: l.account ?? "none" };
}

export async function supportTicket(cfg: Config, p: TicketParams, signal?: AbortSignal, fetchImpl?: typeof fetch, originSession?: TicketSessionOrigin, assertInvocationCurrent?: () => void): Promise<unknown> {
  if (!cfg.tickets?.enabled) throw new Error("Support tickets are off for this box. A box user can turn them on in the Arc Forge connector settings.");
  if (!cfg.accessClientId || typeof cfg.accessClientSecret !== "string") throw new Error("The connector has no console token yet. Ask Arc Forge support to connect this box.");
  const client = createConsoleClient({ baseUrl: cfg.consoleUrl ?? "https://platform.arcforge.au", clientId: cfg.accessClientId, clientSecret: cfg.accessClientSecret, signal, fetchImpl, assertInvocationCurrent });
  return runTicketAction(client, p, fullLimit(cfg.tickets.limit), originSession);
}

const ticketTool = {
  name: "arcforge_support_ticket",
  label: "Arc Forge support ticket",
  description:
    "Open, list, read, answer, close or reopen Arc Forge support tickets for this box or account. Use 'open' when the user asks for help from Arc Forge or something on the box is broken that the agent cannot fix. The Arc Forge console decides which tickets this agent may see and change.",
  parameters: params,
};

const entry = defineToolPlugin({
  id: PLUGIN_ID,
  name: "Arc Forge connector",
  description: "The box line to the Arc Forge console. Applies the console's agent picture, name, update and telemetry settings, and gives the agent a support ticket tool.",
  configSchema,
  tools: (tool) => [
    tool({
      ...ticketTool,
      factory({ api, config, toolContext }) {
        // The host supplies these out of band. They are never tool arguments.
        return {
          ...ticketTool,
          async execute(_id, input, signal) {
            signal?.throwIfAborted();
            const action = input as TicketParams;
            const assertCurrent = toolContext.assertInvocationCurrent;
            assertCurrent?.();
            const originSession = assertCurrent && (action.action === "open" || action.action === "reply")
              ? await readSessionRevision(api, toolContext)
              : undefined;
            assertCurrent?.();
            signal?.throwIfAborted();
            const result = {
              data: await supportTicket(liveConfig(api, config as Config), action, signal, undefined, originSession, assertCurrent),
            };
            return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
          },
        };
      },
    }),
  ],
});

/** The live config, so a token added after start resolves without a restart. */
function liveConfig(api: unknown, captured: Config): Config {
  const a = api as { runtime?: { config?: { current?: () => unknown } }; config?: unknown; pluginConfig?: unknown } | undefined;
  if (!a) return captured;
  const current = (a.runtime?.config?.current?.() ?? a.config) as { plugins?: { entries?: Record<string, { config?: Config }> } } | undefined;
  const live = current?.plugins?.entries?.[PLUGIN_ID]?.config ?? (a.pluginConfig as Config | undefined);
  return live && Object.keys(live).length ? live : captured;
}

type Api = {
  runtime: { version?: string; config: { current(): unknown; mutateConfigFile(p: { afterWrite: { mode: "auto" }; mutate(draft: unknown): void }): Promise<unknown> } };
  registerService(service: unknown): void;
};

const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;

/** The box side of the settings line, through stock OpenClaw config only. */
function boxOf(api: Api): Box {
  const version = api.runtime.version ?? "";
  return {
    read: () => (api.runtime.config.current() ?? {}) as BoxConfig,
    write: async (mutate) => {
      await api.runtime.config.mutateConfigFile({ afterWrite: { mode: "auto" }, mutate: (draft) => mutate(draft as BoxConfig) });
    },
    // The box's one main agent. With several and none marked default, the
    // connector leaves the picture and name alone.
    agentId: (cfg) => {
      try {
        return tryResolveDefaultAgentId(cfg as never) ?? undefined;
      } catch {
        return undefined;
      }
    },
    openclawVersion: VERSION.test(version) ? version : "unknown",
  };
}

type ServiceContext = { stateDir: string; logger: { warn(msg: string): void } };

// The settings line runs only once the box has its console token; until then
// it does nothing and says nothing.
const register = entry.register;
entry.register = (api) => {
  register(api);
  registerSupportSession(api);
  registerSupportDrafts(api, PLUGIN_ID);
  const a = api as unknown as Api;
  const box = boxOf(a);
  let timers: ReturnType<typeof setTimeout>[] = [];
  a.registerService({
    id: "settings-line",
    reload: { configPrefixes: [`plugins.entries.${PLUGIN_ID}`] },
    start(ctx: ServiceContext) {
      const run = async () => {
        const cfg = liveConfig(api, {});
        if (!cfg.accessClientId || typeof cfg.accessClientSecret !== "string") return;
        const client = createConsoleClient({ baseUrl: cfg.consoleUrl ?? "https://platform.arcforge.au", clientId: cfg.accessClientId, clientSecret: cfg.accessClientSecret });
        try {
          await syncOnce(client, box, ctx.stateDir);
        } catch (e) {
          ctx.logger.warn(`Arc Forge connector: settings line: ${e instanceof Error ? e.message : String(e)}`);
        }
      };
      let busy = false;
      const tick = () => {
        if (busy) return;
        busy = true;
        void run().finally(() => (busy = false));
      };
      timers = [setTimeout(tick, 5_000), setInterval(tick, EVERY_MS)];
      for (const t of timers) t.unref?.();
    },
    stop() {
      for (const t of timers) clearTimeout(t);
      timers = [];
    },
  });
};

// A verified release host can select this entry. Default installs stay off.
export function withInventory(host: HostAdmission): typeof entry {
  return { ...entry, register(api) {
    entry.register(api);
    registerInventory(api, host);
  } };
}

export default entry;
