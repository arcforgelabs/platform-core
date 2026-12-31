import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { describe, expect, it, vi } from "vitest";
import { exactTranscript, registerSupportSession } from "./support-session.js";
import { SUPPORT_SESSION_METHOD } from "./support-session-contract.js";

const original = "13b581e7-ba46-4400-8b4a-dcf7fea7c000";
const reset = "13b581e7-ba46-4400-8b4a-dcf7fea7c001";

describe("exact support session", () => {
  it("requires a signed-in Gateway operator profile with read scope", () => {
    const registerGatewayMethod = vi.fn();
    registerSupportSession({ registerGatewayMethod } as unknown as OpenClawPluginApi);
    expect(registerGatewayMethod).toHaveBeenCalledWith(
      SUPPORT_SESSION_METHOD,
      expect.any(Function),
      { scope: "operator.read", profileAccess: "required" },
    );
  });

  it("withholds history after the logical key is reset", () => {
    const messages = [{ role: "user", content: "This is a different transcript." }];
    expect(exactTranscript(original, { sessionId: reset, messages })).toBeUndefined();
    expect(exactTranscript(original, { messages })).toBeUndefined();
  });

  it("rejects a reset during history even if the session UUID stays the same", async () => {
    const key = "agent:main:support";
    const dispatch = vi.fn().mockResolvedValue({
      ok: true,
      payload: { sessionId: original, messages: [{ role: "assistant", content: "Replacement transcript" }] },
    });
    const entry = vi.fn()
      .mockResolvedValueOnce({ sessionId: original, lifecycleRevision: original })
      .mockResolvedValueOnce({ sessionId: original, lifecycleRevision: reset });
    vi.doMock("openclaw/plugin-sdk/session-store-runtime", () => ({
      resolveStorePath: () => "fixture-store",
      resolveTranscriptSessionKeyBySessionIdAsync: async () => key,
      getSessionEntryAsync: entry,
    }));
    vi.doMock("openclaw/plugin-sdk/gateway-method-runtime", () => ({ dispatchGatewayMethod: dispatch }));
    try {
      const registerGatewayMethod = vi.fn();
      registerSupportSession({ registerGatewayMethod, runtime: { config: { current: () => ({}) } } } as unknown as OpenClawPluginApi);
      const handler = registerGatewayMethod.mock.calls[0]![1];
      const respond = vi.fn();

      await handler({ params: { agent: "main", session: original, revision: original }, respond });

      expect(dispatch).toHaveBeenCalledWith("chat.history", { sessionKey: key, agentId: "main", limit: 100 });
      expect(respond).toHaveBeenCalledWith(true, { messages: null });
    } finally {
      vi.doUnmock("openclaw/plugin-sdk/session-store-runtime");
      vi.doUnmock("openclaw/plugin-sdk/gateway-method-runtime");
    }
  });

  it("shows only text from the original conversation", () => {
    expect(exactTranscript(original, {
      sessionId: original,
      messages: [
        { role: "user", content: "Open a ticket." },
        { role: "toolResult", content: "Internal diagnostics" },
        {
          role: "assistant",
          content: [
            { type: "toolCall", name: "arcforge_support_ticket" },
            { type: "text", text: "The request is open." },
          ],
        },
      ],
    })).toEqual([
      { author: "User", text: "Open a ticket." },
      { author: "OpenClaw", text: "The request is open." },
    ]);
  });
});
