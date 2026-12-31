import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { dispatchGatewayMethod } from "openclaw/plugin-sdk/gateway-method-runtime";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

const methodPrefix = "robo-local-browser.";
const turnLifetime = 15 * 60_000;
const pollTimeout = 20_000;
const actionTimeout = 10_000;
const handoffTimeout = 5 * 60_000;
const handoffEvent = "plugin.arcforgelabs-robo-local-browser.handoff";
const handoffReasons = ["sign-in", "verification", "other"];
const handoffView = "browser-handoff";

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function identifier(value) {
  return typeof value === "string" && /^[\w-]{1,128}$/.test(value);
}

function parseAction(input) {
  const value = record(input);
  switch (value?.kind) {
    case "inspect":
      return { kind: "inspect" };
    case "handoff":
      if (handoffReasons.includes(value.reason)) {
        return { kind: "handoff", reason: value.reason };
      }
      throw new Error("Choose sign-in, verification, or other for the browser handoff.");
    case "click":
      if (Number.isFinite(value.x) && value.x >= 0 && Number.isFinite(value.y) && value.y >= 0) {
        return { kind: "click", x: value.x, y: value.y };
      }
      throw new Error("Click needs x and y from the current page inspection.");
    case "type":
      if (typeof value.text === "string" && value.text.length > 0 && value.text.length <= 4_000) {
        return { kind: "type", text: value.text };
      }
      throw new Error("Type needs between 1 and 4,000 characters.");
    default:
      throw new Error("Choose inspect, click, type, or handoff.");
  }
}

function result(value) {
  return { content: [{ type: "text", text: JSON.stringify(value) }], details: value };
}

function requestContext(client) {
  if (!client?.connId || !client.connectionSignal || client.connectionSignal.aborted) {
    throw new Error("Open a signed-in desktop window before using the local browser.");
  }
  return { id: client.connId, signal: client.connectionSignal };
}

export default definePluginEntry({
  id: "arcforgelabs-robo-local-browser",
  name: "Linux Desktop Browser",
  description: "Let your agent read, click and type in the browser tab you see on your Linux desktop.",
  register(api) {
    api.session.controls.registerControlUiDescriptor({
      id: handoffView,
      surface: "inline",
      label: "Browser handoff",
      requiredScopes: ["operator.read"],
      version: 1,
    });
    const runKey = randomBytes(32);
    const turns = new Map();
    const handoffs = new Map();
    const completedByConnection = new WeakMap();
    const inspectionByConnection = new WeakMap();

    function close(turn, message, handoffOutcome = "cancelled") {
      if (turn.closed) {
        return;
      }
      turn.closed = true;
      turn.connection.signal.removeEventListener("abort", turn.disconnect);
      turn.poll?.(null);
      turn.pending?.finish(null, new Error(message));
      if (handoffs.get(turn.tabId)?.turn === turn) {
        handoffs.get(turn.tabId).finish(handoffOutcome);
      }
    }

    function activeTurn(id, client) {
      const connection = requestContext(client);
      const turn = turns.get(id);
      if (!turn || turn.closed || turn.connection.id !== connection.id ||
          turn.connection.signal !== connection.signal) {
        throw new Error("This desktop browser turn is closed.");
      }
      return turn;
    }

    api.registerGatewayMethod(
      methodPrefix + "send",
      async ({ client, context, params, respond }) => {
        const connection = requestContext(client);
        const chat = record(params.chat);
        const tabId = params.tabId;
        if (!chat || !identifier(chat.idempotencyKey) || !identifier(tabId) ||
            typeof chat.sessionKey !== "string" || !chat.sessionKey ||
            chat.toolBindings !== undefined || chat.intent !== undefined ||
            chat.queueMode === "steer" || typeof chat.message !== "string" ||
            /^[!/]/.test(chat.message.trimStart())) {
          throw new Error("This message cannot use a local browser tab.");
        }
        // The stock chat RPC uses its idempotency key as the run ID. Issue
        // our own before dispatch so a caller cannot claim an existing run.
        const id = createHmac("sha256", runKey)
          .update(JSON.stringify([chat.sessionKey, chat.idempotencyKey]))
          .digest("hex");
        const previous = turns.get(id);
        if (previous) {
          // A retry recovers the stock result. It never transfers browser control.
          const response = await previous.response;
          respond(response.ok, response.payload, response.error);
          return;
        }
        if (turns.size >= 1024) {
          throw new Error("The local browser has too many recent turns. Try again later.");
        }
        const disconnect = () => close(turn, "The desktop browser disconnected.");
        const turn = {
          id,
          connection,
          sessionKey: chat.sessionKey,
          tabId,
          needsInspection: handoffs.has(tabId),
          disconnect,
          closed: false,
          expiresAt: Date.now() + turnLifetime,
          publishHandoff: (notice) =>
            context.broadcastToConnIds(handoffEvent, notice, new Set([connection.id])),
        };
        setTimeout(() => {
          close(turn, "The desktop browser turn expired.", "expired");
          turns.delete(id);
        }, turnLifetime).unref();
        turns.set(id, turn);
        connection.signal.addEventListener("abort", disconnect, { once: true });
        try {
          turn.response = Promise.resolve().then(() =>
            dispatchGatewayMethod("chat.send", { ...chat, idempotencyKey: id }));
          const response = await turn.response;
          if (!response.ok || response.payload?.runId !== id) {
            close(turn, "OpenClaw did not start the desktop browser turn.");
          }
          respond(response.ok, response.payload, response.error);
        } catch (error) {
          close(turn, "OpenClaw could not start the desktop browser turn.");
          throw error;
        }
      },
      { scope: "operator.write" },
    );

    api.registerGatewayMethod(
      methodPrefix + "poll",
      async ({ client, params }) => {
        const turn = activeTurn(params.runId, client);
        if (turn.poll) {
          throw new Error("The desktop already has a browser poll pending.");
        }
        const deliver = (pending) => {
          const leaseMs = pending.deadline - Date.now();
          if (leaseMs <= 0) {
            pending.expire();
            return null;
          }
          pending.delivered = true;
          return { id: pending.id, action: pending.action, tabId: turn.tabId, deadline: pending.deadline, leaseMs };
        };
        if (turn.pending && !turn.pending.delivered) {
          return deliver(turn.pending);
        }
        return await new Promise((resolve) => {
          function finish(pending) {
            clearTimeout(timer);
            turn.poll = undefined;
            resolve(pending ? deliver(pending) : null);
          }
          const timer = setTimeout(() => finish(null), pollTimeout);
          timer.unref();
          turn.poll = finish;
        });
      },
      { scope: "operator.write" },
    );

    api.registerGatewayMethod(
      methodPrefix + "claim",
      ({ client, params }) => {
        const turn = activeTurn(params.runId, client);
        const pending = turn.pending;
        if (!pending?.delivered || pending.id !== params.id || pending.claimed) {
          throw new Error("This desktop browser action is no longer pending.");
        }
        const leaseMs = pending.deadline - Date.now();
        if (leaseMs <= 0) {
          pending.expire();
          throw new Error("This desktop browser action expired.");
        }
        pending.claimed = true;
        return { leaseMs, deadline: pending.deadline };
      },
      { scope: "operator.write" },
    );

    api.registerGatewayMethod(
      methodPrefix + "reply",
      ({ client, params }) => {
        const turn = activeTurn(params.runId, client);
        const pending = turn.pending;
        if (!pending?.claimed || pending.id !== params.id) {
          throw new Error("This desktop browser action is no longer pending.");
        }
        if (pending.deadline <= Date.now()) {
          pending.expire();
          throw new Error("This desktop browser action expired.");
        }
        pending.finish(params.result);
        return { ok: true };
      },
      { scope: "operator.write" },
    );

    api.registerGatewayMethod(
      methodPrefix + "handoff.list",
      ({ client }) => {
        const connection = requestContext(client);
        let completed = completedByConnection.get(connection.signal);
        if (!completed) {
          completed = new Map();
          completedByConnection.set(connection.signal, completed);
        }
        return [
          ...completed.values(),
          ...[...handoffs.values()]
            .filter(({ turn }) => turn.connection.id === connection.id &&
              turn.connection.signal === connection.signal)
            .map(({ notice }) => notice),
        ];
      },
      { scope: "operator.write" },
    );

    api.registerGatewayMethod(
      methodPrefix + "handoff.resolve",
      ({ client, params }) => {
        const turn = activeTurn(params.runId, client);
        const handoff = handoffs.get(turn.tabId);
        if (handoff?.turn !== turn || handoff.notice.id !== params.id ||
            !["completed", "skipped"].includes(params.outcome)) {
          throw new Error("This browser handoff is no longer pending.");
        }
        if (Date.now() >= handoff.notice.deadline) {
          handoff.finish("expired");
          throw new Error("This browser handoff expired.");
        }
        handoff.finish(params.outcome);
        return { ok: true };
      },
      { scope: "operator.write" },
    );

    function requestHandoff(turn, toolCallId, reason, signal) {
      const completed = completedByConnection.get(turn.connection.signal);
      if (!completed) {
        turn.manualOnly = true;
        throw new Error("The desktop handoff card is unavailable. Ask the user to finish in the browser and send a new message.");
      }
      const boundTurns = [...turns.values()].filter(other => !other.closed && other.tabId === turn.tabId);
      if (boundTurns.some(other => other.pending)) {
        throw new Error("Wait for the current local browser action before handing over this tab.");
      }
      for (const bound of boundTurns) bound.needsInspection = true;
      let tabs = inspectionByConnection.get(turn.connection.signal);
      if (!tabs) {
        tabs = new Set();
        inspectionByConnection.set(turn.connection.signal, tabs);
      }
      tabs.add(turn.tabId);
      return new Promise((resolve) => {
        const deadline = Math.min(Date.now() + handoffTimeout, turn.expiresAt);
        const notice = {
          id: randomUUID(), runId: turn.id, sessionKey: turn.sessionKey,
          tabId: turn.tabId, toolCallId, reason, deadline,
        };
        function finish(outcome) {
          clearTimeout(timer);
          signal?.removeEventListener("abort", aborted);
          handoffs.delete(turn.tabId);
          turn.manualOnly = outcome !== "completed";
          const response = result({ status: outcome, ...(outcome === "completed" && { inspectBeforeActing: true }) });
          if (outcome === "completed") {
            completed.set(notice.id, { ...notice, state: "completed" });
            if (completed.size > 64) completed.delete(completed.keys().next().value);
            const view = api.inlineView(handoffView, { id: notice.id }, {
              version: 1, summary: "Browser control returned",
            });
            Object.assign(response.details, view.details);
          }
          resolve(response);
          turn.publishHandoff({ id: notice.id, outcome });
        }
        const aborted = () => finish("cancelled");
        const timer = setTimeout(() => finish("expired"), deadline - Date.now());
        timer.unref();
        handoffs.set(turn.tabId, { turn, notice, finish });
        signal?.addEventListener("abort", aborted, { once: true });
        turn.publishHandoff(notice);
      });
    }

    api.registerGatewayMethod(
      methodPrefix + "close",
      ({ client, params }) => {
        const turn = activeTurn(params.runId, client);
        close(turn, "The desktop browser turn ended.");
        return { ok: true };
      },
      { scope: "operator.write" },
    );

    api.registerTool(
      (ctx) => ({
        name: "local_browser",
        description: "Inspect, click, or type in the visible WebKit tab bound to this desktop chat turn. Inspect first and use its coordinates. Use handoff for sign-in, verification, or any step the user must perform. It waits for the user to return control. Inspect again after a completed handoff. If it is skipped, cancelled, or expires, stop using the local tab and wait for the user. Use the regular browser tool for VPS browsing.",
        parameters: {
          type: "object",
          additionalProperties: false,
          required: ["kind"],
          properties: {
            kind: { type: "string", enum: ["inspect", "click", "type", "handoff"] },
            reason: { type: "string", enum: handoffReasons, description: "Required for handoff." },
            x: { type: "number", minimum: 0 },
            y: { type: "number", minimum: 0 },
            text: { type: "string", maxLength: 4000 },
          },
        },
        async execute(callId, input, signal) {
          const action = parseAction(input);
          ctx.assertInvocationCurrent?.();
          const turn = turns.get(ctx.runId);
          if (!turn || turn.closed || turn.connection.signal.aborted || ctx.sessionKey !== turn.sessionKey) {
            throw new Error("This turn has no local browser tab. Open the tab in the Linux desktop chat and send a new message.");
          }
          signal?.throwIfAborted();
          if (turn.manualOnly) {
            throw new Error("This tab is with the user. Wait for them to send a new message.");
          }
          if (handoffs.has(turn.tabId)) {
            throw new Error("The user has control of this browser tab.");
          }
          if (action.kind === "handoff") {
            return requestHandoff(turn, callId, action.reason, signal);
          }
          const inspectionTabs = inspectionByConnection.get(turn.connection.signal);
          if ((turn.needsInspection || inspectionTabs?.has(turn.tabId)) && action.kind !== "inspect") {
            throw new Error("Inspect the tab after the user returns control.");
          }
          if (turn.pending) {
            throw new Error("Wait for the current local browser action to finish.");
          }
          const reply = await new Promise((resolve, reject) => {
            function finish(value, error) {
              clearTimeout(timer);
              signal?.removeEventListener("abort", aborted);
              turn.pending = undefined;
              if (error) {
                reject(error);
              } else {
                resolve(value);
              }
            }
            const aborted = () => finish(null, new Error("The browser action was cancelled."));
            const expire = () => finish(null, new Error(
              "The desktop did not confirm the action. Inspect the tab before retrying.",
            ));
            const timer = setTimeout(expire, actionTimeout);
            timer.unref();
            signal?.addEventListener("abort", aborted, { once: true });
            const pending = {
              id: randomUUID(), action, finish, expire, delivered: false, deadline: Date.now() + actionTimeout,
            };
            turn.pending = pending;
            turn.poll?.(pending);
          });
          if (reply?.ok !== true) {
            throw new Error(typeof reply?.error === "string" ? reply.error : "The local browser action failed.");
          }
          if (action.kind === "inspect") {
            turn.needsInspection = false;
            inspectionTabs?.delete(turn.tabId);
          }
          return result(action.kind === "inspect" ? { page: reply.page } : { ok: true });
        },
      }),
      { name: "local_browser", optional: true },
    );
  },
});
