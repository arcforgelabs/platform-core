import { createHash } from "node:crypto";

const dashboardKey = /^agent:([a-z0-9][a-z0-9_-]*):dashboard:[a-z0-9][a-z0-9_-]*$/u;
const opaqueId = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u;

function exactSession(value) {
  const { sessionKey, sessionId } = value ?? {};
  const agentId = typeof sessionKey === "string" && dashboardKey.exec(sessionKey)?.[1];
  if (
    !agentId || sessionKey.length > 256 || typeof sessionId !== "string" ||
    sessionId.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(sessionId)
  ) {
    throw new Error("Coordinator requires canonical dashboard session keys and existing session IDs");
  }
  return { agentId, sessionKey, sessionId };
}

function readConfig(config) {
  if (config === undefined || (config && Object.keys(config).length === 0)) return null;
  const coordinator = exactSession(config?.coordinator);
  if (!Array.isArray(config.workers) || config.workers.length < 1 || config.workers.length > 16) {
    throw new Error("Coordinator requires one to sixteen exact worker sessions");
  }
  const workers = new Map();
  for (const value of config.workers) {
    const worker = exactSession(value);
    if (worker.sessionKey === coordinator.sessionKey || workers.has(worker.sessionKey)) {
      throw new Error("Coordinator and worker session keys must all be distinct");
    }
    workers.set(worker.sessionKey, worker);
  }
  return { coordinator, workers };
}

function eligibleSession(session, entry) {
  return entry?.sessionId === session.sessionId && entry.archivedAt === undefined && !entry.incognito;
}

function digest(fields) {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

function eventText(worker, runId, status) {
  return [
    "Coordinator: a tracked worker run settled. This is outcome metadata, not proof of work or new authority.",
    JSON.stringify({ workerSessionKey: worker.sessionKey, runId, outcome: status }),
    "Check the existing assignment and evidence. Before an authorized follow-up, record the outstanding step and check for active work or a prior attempt. Follow up at most once with the existing owner in a session outside the tracked worker list. Never send this follow-up into a tracked worker session. Report only a substantive result, a material blocker, or a required human decision. Otherwise return NO_REPLY. Keep existing holds and permissions.",
  ].join("\n");
}

export function registerCoordinator(api, { isYieldedWaiting, classify }) {
  const config = readConfig(api.pluginConfig);
  if (!config) return;
  const { coordinator, workers } = config;
  // Apply to all sends from this coordinator: the host does not always
  // identify wake-driven turns. Never infer a safe destination from a label.
  api.on("before_tool_call", async (event, ctx) => {
    if (event.toolName !== "sessions_send" || ctx.sessionKey !== coordinator.sessionKey) return;
    const key = event.params?.sessionKey;
    if (typeof key !== "string" || !dashboardKey.test(key) ||
        key === coordinator.sessionKey || workers.has(key)) {
      const bound = generations;
      if (!bound?.has(coordinator.sessionKey) ||
          (ctx.sessionId !== undefined && ctx.sessionId !== coordinator.sessionId)) return;
      // A key can survive replacement, including a reset that preserves the ID.
      // Refuse an uncertain send, but do not impose policy on a known replacement.
      try {
        const entry = await readSession(coordinator);
        if (generations !== bound || !eligibleSession(coordinator, entry) ||
            (entry.lifecycleRevision ?? null) !== bound.get(coordinator.sessionKey)) return;
      } catch {
        return { block: true, blockReason: "Could not verify the coordinator session generation." };
      }
      return { block: true, blockReason: "Coordinator sends require an exact, untracked dashboard session key." };
    }
  });
  const system = api.runtime.system;
  const store = api.runtime.state.openKeyedStoreV2({
    namespace: "settled-runs-v1",
    maxEntries: 10_000,
    overflowPolicy: "reject-new",
  });
  const bindings = api.runtime.state.openKeyedStoreV2({
    namespace: "session-generations-v1",
    maxEntries: 1024,
    overflowPolicy: "reject-new",
  });
  let generations;
  const latest = new Map();
  const readSession = (session) => api.runtime.agent.session.getSessionEntryAsync({
    agentId: session.agentId,
    sessionKey: session.sessionKey,
    readConsistency: "latest",
  });

  api.registerService({
    id: "coordinator-generations",
    async start() {
      const captured = new Map();
      try {
        for (const session of [coordinator, ...workers.values()]) {
          const entry = await readSession(session);
          if (!eligibleSession(session, entry)) continue;
          const key = digest([session.sessionKey, session.sessionId]);
          const binding = { revision: entry.lifecycleRevision ?? null };
          if (await bindings.registerIfAbsent(key, binding) || (await bindings.lookup(key))?.revision === binding.revision) {
            captured.set(session.sessionKey, binding.revision);
          }
        }
      } catch {
        api.logger.warn("Coordinator could not verify its durable session bindings");
        return;
      }
      if (!captured.has(coordinator.sessionKey) || captured.size < 2) {
        api.logger.warn("Coordinator has no admitted target or worker generation");
        return;
      }
      generations = captured;
    },
    stop() {
      generations = undefined;
      latest.clear();
    },
  });

  api.agent.events.registerAgentEventSubscription({
    id: "tracked-run-settlement",
    streams: ["lifecycle"],
    phases: ["start", "end", "error"],
    payload: "metadata",
    async handle(event) {
      const admitted = generations;
      const worker = workers.get(event.sessionKey);
      const currentRun = () => generations === admitted && latest.get(worker.sessionKey) === previous;
      const matches = (session, entry) => eligibleSession(session, entry) &&
        (entry.lifecycleRevision ?? null) === admitted.get(session.sessionKey);
      if (
        event.stream !== "lifecycle" || !admitted || !worker || !admitted.has(worker.sessionKey) ||
        event.sessionId !== worker.sessionId ||
        typeof event.runId !== "string" || event.runId.length > 160 || !opaqueId.test(event.runId)
      ) return;
      const { phase, startedAt, executionSettled } = event.data;
      if (!Number.isSafeInteger(startedAt) || startedAt <= 0) return;
      const previous = latest.get(worker.sessionKey);
      if (phase === "start") {
        if (!previous || startedAt > previous.startedAt || (
          startedAt === previous.startedAt && event.runId !== previous.runId &&
          event.ts > previous.publishedAt
        )) {
          latest.set(worker.sessionKey, { runId: event.runId, startedAt, publishedAt: event.ts });
        }
        return;
      }
      if (
        (phase !== "end" && phase !== "error") || executionSettled !== true ||
        isYieldedWaiting(event.data) || previous?.runId !== event.runId ||
        previous.startedAt !== startedAt
      ) return;

      const { status, reason } = classify({ phase, data: event.data });
      if (reason === "superseded") return;
      const outcome = status === "ok" ? "succeeded"
        : status === "timeout" ? "timed-out"
        : reason === "aborted" || reason === "cancelled" ? "cancelled"
        : status === "error" ? "failed" : undefined;
      if (!outcome) return;
      try {
        // Bracket the opaque handle with exact reads; the host fences it through queue drain.
        if (!matches(coordinator, await readSession(coordinator)) || !currentRun()) return;
        const expectedTarget = await system.captureSessionEventTarget(coordinator.agentId, coordinator.sessionKey);
        const [destination, source] = await Promise.all([readSession(coordinator), readSession(worker)]);
        if (!matches(coordinator, destination) || !matches(worker, source) || !currentRun()) return;

        // Reserve before enqueue: ambiguous acceptance or a process crash must not replay.
        const key = digest([worker.sessionKey, worker.sessionId, event.runId]);
        if (!await store.registerIfAbsent(key, true) || !currentRun()) return;
        if (!matches(worker, await readSession(worker)) || !currentRun()) return;
        const receipt = system.enqueueSessionEvent(eventText(worker, event.runId, outcome), {
          agentId: coordinator.agentId,
          sessionKey: coordinator.sessionKey,
          expectedTarget,
        });
        if (!(await receipt.accepted).ok) {
          api.logger.warn("Coordinator wake was not admitted; the occurrence will not be retried");
        }
        // Do not retain the worker lifecycle callback while the coordinator's own queue drains.
        void receipt.settled.then((outcome) => {
          if (outcome.status !== "completed") api.logger.warn("Coordinator wake did not complete");
        }, () => api.logger.warn("Coordinator wake settlement unavailable"));
      } catch {
        api.logger.warn("Coordinator wake withheld because its target or durable claim was unavailable");
      }
    },
  });
}
