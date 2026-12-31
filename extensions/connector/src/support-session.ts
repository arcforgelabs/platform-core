import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import type { OpenClawPluginToolContext } from "openclaw/plugin-sdk/core";
import type { TicketSessionOrigin } from "./tickets.js";
import { SUPPORT_SESSION_METHOD } from "./support-session-contract.js";
const AGENT = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function readSessionRevision(api: OpenClawPluginApi, context: OpenClawPluginToolContext): Promise<TicketSessionOrigin | undefined> {
  const { sessionKey: key, sessionId: id } = context;
  const agentId = /^agent:([a-z0-9][a-z0-9_-]{0,63}):/.exec(key ?? "")?.[1];
  if (!key || key.length > 512 || /[\x00-\x1f\x7f]/.test(key) || !id || !SESSION_ID.test(id) || !agentId) return;
  if (context.agentId && context.agentId !== agentId) return;
  try {
    const entry = await currentSession(api, agentId, key);
    const revision = entry?.lifecycleRevision;
    if (entry?.sessionId === id && revision && SESSION_ID.test(revision)) return { key, id, revision };
  } catch {
    // A missing runtime capability does not prevent the agent from opening a ticket.
  }
}

async function currentSession(api: OpenClawPluginApi, agentId: string, sessionKey: string) {
  const { resolveStorePath, getSessionEntryAsync } = await import("openclaw/plugin-sdk/session-store-runtime");
  const storePath = resolveStorePath(api.runtime.config.current().session?.store, { agentId });
  return getSessionEntryAsync({ agentId, sessionKey, storePath, readConsistency: "latest" });
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function exactTranscript(expectedId: string, history: unknown) {
  const result = record(history);
  if (result?.sessionId !== expectedId || !Array.isArray(result.messages)) return;
  return result.messages.flatMap((value: unknown) => {
    const message = record(value);
    if (message?.role !== "user" && message?.role !== "assistant") return [];
    const content = message.content;
    const text = typeof content === "string" ? content : Array.isArray(content)
      ? content.flatMap((part: unknown) => {
          const item = record(part);
          return item?.type === "text" && typeof item.text === "string" ? [item.text] : [];
        }).join("\n")
      : "";
    return text.trim() ? [{ author: message.role === "user" ? "User" : "OpenClaw", text }] : [];
  });
}

export function registerSupportSession(api: OpenClawPluginApi) {
  api.registerGatewayMethod?.(SUPPORT_SESSION_METHOD, async ({ params, respond }) => {
    const { agent: agentId, session: sessionId, revision } = params;
    const messages = typeof agentId === "string" && AGENT.test(agentId)
      && typeof sessionId === "string" && SESSION_ID.test(sessionId)
      && typeof revision === "string" && SESSION_ID.test(revision)
      ? await readExact(api, agentId, sessionId, revision)
      : undefined;
    respond(true, { messages: messages ?? null });
  }, { scope: "operator.read", profileAccess: "required" });
}

async function readExact(api: OpenClawPluginApi, agentId: string, sessionId: string, revision: string) {
  try {
    const { resolveStorePath, resolveTranscriptSessionKeyBySessionIdAsync } = await import("openclaw/plugin-sdk/session-store-runtime");
    const { dispatchGatewayMethod } = await import("openclaw/plugin-sdk/gateway-method-runtime");
    const cfg = api.runtime.config.current();
    const storePath = resolveStorePath(cfg.session?.store, { agentId });
    const sessionKey = await resolveTranscriptSessionKeyBySessionIdAsync({ agentId, sessionId, storePath });
    if (!sessionKey || (await currentSession(api, agentId, sessionKey))?.lifecycleRevision !== revision) return;
    // A reset can keep the session UUID. Check its lifecycle before and after
    // reading history with the caller's Gateway identity and scopes.
    const result = await dispatchGatewayMethod("chat.history", { sessionKey, agentId, limit: 100 });
    if (!result.ok || (await currentSession(api, agentId, sessionKey))?.lifecycleRevision !== revision) return;
    return exactTranscript(sessionId, result.payload);
  } catch {
    // Keep missing, inaccessible, and unsupported sessions indistinguishable.
    return undefined;
  }
}
