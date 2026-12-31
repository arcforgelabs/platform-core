import type { OpenClawPluginApi, OpenClawPluginServiceContextV2 } from "openclaw/plugin-sdk/plugin-entry";
import { automationPrompt, type FollowUp } from "./webhook.js";

export const SOURCE = "arcforgelabs-hubspot";
type Context = OpenClawPluginServiceContextV2;
type Config = { agentId: string; portalId?: string; prompt?: string };
type Delivery = { jobId: string; sourceIdentity: string; eventId: string; receivedAtMs: number; payload: FollowUp["change"] };
type Admit = (batch: FollowUp[]) => Promise<void>;

function scheduler(ctx: Context) {
  const cron = ctx.getCron?.();
  if (!cron?.readEventSources || !cron.runEvent) {
    throw new Error("HubSpot webhooks require an OpenClaw Gateway with plugin event automations.");
  }
  return cron;
}

async function bind(ctx: Context, config: Config) {
  const cron = scheduler(ctx);
  const { agentId, portalId = "" } = config;
  if (!agentId) throw new Error("HubSpot webhook.agentId is required.");
  const owned = async () => (await cron.list({ includeDisabled: true }))
    .filter(job => job.schedule?.kind === "event" && job.schedule.source === SOURCE);
  const message = automationPrompt(config.prompt);
  let jobs = await owned();
  if (!jobs.length) {
    const job = {
      name: "HubSpot",
      description: "Follow up on HubSpot calls and notes, one record per run.",
      enabled: true,
      agentId,
      schedule: { kind: "event", source: SOURCE, options: { agentId, portalId } },
      sessionTarget: "isolated",
      wakeMode: "now",
      payload: { kind: "agentTurn", message },
      delivery: { mode: "none" },
    };
    // The 2026.11 SDK's add signature still requires a time expression for event jobs.
    await cron.add(job as unknown as Parameters<typeof cron.add>[0]);
    jobs = await owned();
  }
  const [job] = jobs;
  if (jobs.length !== 1 || job.agentId !== agentId || job.sessionTarget !== "isolated" ||
      job.schedule?.kind !== "event" || job.schedule.options.portalId !== portalId ||
      job.schedule.options.agentId !== agentId || job.payload?.kind !== "agentTurn") {
    throw new Error("Expected one isolated HubSpot automation for the configured agent and portal.");
  }
  const payload = job.payload as { message?: string; kind: string };
  if (payload.message !== message) {
    const patch = { payload: { kind: "agentTurn", message } };
    await cron.update(job.id, patch);
  }
  const source = (await cron.readEventSources!()).find(entry => entry.jobId === job.id);
  if (!source) throw new Error("HubSpot automation has no event binding.");
  return source;
}

export function registerAutomation(api: OpenClawPluginApi, config: () => Config): Admit {
  let admit: Admit | undefined;
  let close: (() => Promise<void>) | undefined;
  api.registerService({
    id: SOURCE,
    apiVersion: 2,
    reload: { configPrefixes: [`plugins.entries.${SOURCE}`] },
    async start(ctx) {
      const settings = config();
      const binding = await bind(ctx, settings);
      const { jobId } = binding;
      const { signal } = ctx.scheduler;
      let stopped = false;
      function assertCurrent() {
        const live = config();
        if (stopped || signal.aborted || live.agentId !== settings.agentId || live.portalId !== settings.portalId) {
          throw new Error("HubSpot event source retired.");
        }
      }
      async function currentSource() {
        const cron = scheduler(ctx);
        const source = (await cron.readEventSources!()).find(s => s.jobId === jobId);
        const job = (await cron.list({ includeDisabled: true })).find(j => j.id === jobId);
        if (job?.agentId !== settings.agentId || job?.sessionTarget !== "isolated" ||
            job?.schedule?.kind !== "event" || job.schedule.source !== SOURCE) throw new RetiredBinding();
        if (!source || source.options.agentId !== settings.agentId ||
            source.options.portalId !== (settings.portalId ?? "")) throw new RetiredBinding();
        return source;
      }
      const queue = api.runtime.state.openChannelIngressQueue<Delivery>({ accountId: "hubspot" });
      if (!queue.enqueueBatchAuthorized || !queue.enqueueAuthorized) throw new Error("HubSpot requires durable batch admission.");
      const drain = api.runtime.state.openChannelIngressDrain<Delivery>({
        queue, abortSignal: signal, startLimit: 1, orderBy: "received",
        deriveLaneKey: () => SOURCE,
        formatError: () => "HubSpot automation handoff failed",
        onLog: message => ctx.logger.warn(message),
        resolveNonRetryableFailure: error => error instanceof RetiredBinding
          ? { reason: "source_revoked", message: "HubSpot event binding changed" } : null,
        async dispatchClaimedEvent(event) {
          assertCurrent();
          const item = event.payload;
          if (item.jobId !== jobId) throw new RetiredBinding();
          const source = await currentSource();
          if (!source.enabled) return { kind: "pending" };
          if (item.sourceIdentity !== source.sourceIdentity) {
            // Pause/resume rotates the identity. Rebind only to the same verified
            // job, agent and portal. Persist the replacement before retiring the
            // original. The replacement ID makes a crash between writes safe.
            const result = await queue.enqueueAuthorized!(
              `${jobId}:${item.eventId}:${source.sourceIdentity}`,
              { ...item, sourceIdentity: source.sourceIdentity },
              { receivedAt: event.receivedAt, laneKey: SOURCE, assertCurrent },
            );
            if (result.kind === "failed") throw new RetiredBinding();
            return { kind: "completed" };
          }
          // OpenClaw verifies the complete stored envelope against the transfer.
          const { jobId: target, ...input } = item;
          const result = await scheduler(ctx).runEvent!(target, {
            ...input, assertCurrent,
            claim: { queueName: event.queueName, id: event.id, token: event.claim.token },
          });
          if (result.kind === "invalidated") {
            await currentSource();
            return { kind: "pending" };
          }
          // The host commits the claim and run receipt together. A pending
          // claim is released by the drain without spending a failure retry.
          return { kind: result.kind };
        },
      });
      let running: Promise<void> | undefined;
      function wake(delayMs: number) {
        if (stopped || signal.aborted) return;
        ctx.scheduler.schedule({ id: "hubspot-drain", mode: "earliest", delayMs, run() {
          return running ??= pump().finally(() => { running = undefined; });
        } });
      }
      async function pump() {
        let delay = 30_000;
        try {
          assertCurrent();
          await drain.recoverStaleClaims();
          const { started } = await drain.drainOnce();
          await drain.waitForIdle();
          if (started || (await queue.listPending({ limit: 1 })).length) delay = 2_000;
        } catch {
          ctx.logger.warn("HubSpot queue unavailable. Retrying durable deliveries.");
        } finally {
          wake(delay);
        }
      }
      close = async () => {
        stopped = true;
        await running;
        await drain.waitForIdle();
        drain.dispose();
      };
      admit = async batch => {
        assertCurrent();
        const { sourceIdentity } = await currentSource();
        const receivedAt = ctx.scheduler.now();
        const results = await queue.enqueueBatchAuthorized!(batch.map(item => ({
          id: `${jobId}:${item.eventId}`, laneKey: SOURCE, receivedAt,
          payload: { jobId, sourceIdentity, eventId: item.eventId, receivedAtMs: receivedAt, payload: item.change },
        })), { assertCurrent });
        wake(0);
        if (results.some(result => result.kind === "failed")) throw new Error("Retained failed event");
      };
      wake(0);
      ctx.scheduler.schedule({ id: "hubspot-prune", delayMs: 60_000, everyMs: 3_600_000,
        run: () => queue.prune({ completedTtlMs: 7 * 86_400_000 }) });
    },
    async stop() {
      admit = undefined;
      await close?.();
      close = undefined;
    },
  });
  return async batch => {
    if (!admit) throw new Error("HubSpot service unavailable.");
    await admit(batch);
  };
}

class RetiredBinding extends Error {}
