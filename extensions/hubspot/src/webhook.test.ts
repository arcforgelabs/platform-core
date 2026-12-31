import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { automationPrompt, DEFAULT_FOLLOW_UP_PROMPT, createWebhookHandler, signatureV3, verifySignatureV3, WAKE_EVENTS, watchedChanges, type WatchedChange } from "./webhook.js";

const SECRET = "fixture-secret"; const BASE = "https://c0test-hooks.example.com"; const NOW = 1_800_000_000_000;

function request(body: string, headers: Record<string, string>, method = "POST") {
  const req = new PassThrough() as any; req.method = method; req.url = "/hubspot/webhook"; req.headers = headers; req.end(body); return req;
}
function response() { const res: any = { statusCode: 0, headers: {}, body: "", setHeader(k: string, v: string) { this.headers[k] = v; }, end(b: string) { this.body = b; } }; return res; }
function signed(body: string, at = NOW) { return { "x-hubspot-request-timestamp": String(at), "x-hubspot-signature-v3": signatureV3(SECRET, "POST", `${BASE}/hubspot/webhook`, body, String(at)) }; }
function handler(dispatched: WatchedChange[], portal?: string, wakeOn?: readonly string[]) {
  return createWebhookHandler({ secret: () => SECRET, publicUrl: () => BASE, portalId: () => portal, wakeOn: () => wakeOn, now: () => NOW, log: { info() {}, warn() {} }, dispatch: async batch => { dispatched.push(...batch.map(item => item.change)); } });
}

describe("HubSpot webhook", () => {
  it("checks the v3 signature and its age", () => {
    const body = "[]"; const h = signed(body);
    expect(verifySignatureV3({ secret: SECRET, method: "POST", uri: `${BASE}/hubspot/webhook`, body, timestamp: h["x-hubspot-request-timestamp"], signature: h["x-hubspot-signature-v3"], now: NOW })).toBe(true);
    expect(verifySignatureV3({ secret: SECRET, method: "POST", uri: `${BASE}/hubspot/webhook`, body: "[1]", timestamp: h["x-hubspot-request-timestamp"], signature: h["x-hubspot-signature-v3"], now: NOW })).toBe(false);
    expect(verifySignatureV3({ secret: SECRET, method: "POST", uri: `${BASE}/hubspot/webhook`, body, timestamp: h["x-hubspot-request-timestamp"], signature: h["x-hubspot-signature-v3"], now: NOW + 6 * 60_000 })).toBe(false);
  });

  it("keeps calls and notes, one per record, for the right portal only", () => {
    const events = [
      { objectTypeId: "0-48", objectId: 11, portalId: 7, subscriptionType: "object.creation" },
      { objectTypeId: "0-48", objectId: 11, portalId: 7, subscriptionType: "object.propertyChange", propertyName: "hs_call_has_transcript" },
      { objectTypeId: "0-46", objectId: 12, portalId: 7, subscriptionType: "object.creation" },
      { objectTypeId: "0-1", objectId: 13, portalId: 7, subscriptionType: "object.creation" },
      { objectTypeId: "0-48", objectId: 14, portalId: 8, subscriptionType: "object.creation" },
      { objectTypeId: "0-48", objectId: "x", portalId: 7 },
    ];
    expect(watchedChanges(events, "7", WAKE_EVENTS)).toEqual([
      { kind: "call", objectId: "11", portalId: "7", reasons: ["object.creation", "object.propertyChange:hs_call_has_transcript"] },
      { kind: "note", objectId: "12", portalId: "7", reasons: ["object.creation"] },
    ]);
  });

  it("refuses an unsigned request and starts nothing", async () => {
    const dispatched: WatchedChange[] = []; const res = response();
    await handler(dispatched)(request('[{"objectTypeId":"0-48","objectId":1}]', { "x-hubspot-request-timestamp": String(NOW), "x-hubspot-signature-v3": "bad" }), res);
    expect(res.statusCode).toBe(401); expect(dispatched).toEqual([]);
  });

  it("waits for durable admission and supplies stable retry IDs without suppressing later changes", async () => {
    const ids: string[] = [];
    const event = { eventId: 1, objectTypeId: "0-48", objectId: 21, portalId: 7,
      subscriptionType: "object.propertyChange", propertyName: "hs_call_summary" };
    for (const [attemptNumber, occurredAt] of [[0, 100], [1, 100], [0, 200]]) {
      const body = JSON.stringify([{ ...event, attemptNumber, occurredAt }]);
      const res = response();
      const handle = createWebhookHandler({
        secret: () => SECRET, publicUrl: () => BASE, portalId: () => "7",
        now: () => NOW, log: { info() {}, warn() {} },
        dispatch: async batch => {
          await Promise.resolve();
          expect(res.statusCode).toBe(0);
          ids.push(batch[0].eventId);
          if (!attemptNumber && occurredAt === 100) throw new Error("storage unavailable");
        },
      });
      await handle(request(body, signed(body)), res);
      expect(res.statusCode).toBe(ids.length === 1 ? 503 : 200);
    }
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[1]);
  });

  it("wakes only on the summary and new notes by default, and on what webhook.wakeOn lists", async () => {
    const events = [
      { objectTypeId: "0-48", objectId: 31, portalId: 7, subscriptionType: "object.creation" },
      { objectTypeId: "0-48", objectId: 31, portalId: 7, subscriptionType: "object.propertyChange", propertyName: "hs_call_body" },
      { objectTypeId: "0-48", objectId: 32, portalId: 7, subscriptionType: "object.propertyChange", propertyName: "hs_call_summary" },
      { objectTypeId: "0-46", objectId: 33, portalId: 7, subscriptionType: "object.creation" },
    ];
    expect(watchedChanges(events, "7").map((c) => c.objectId)).toEqual(["32", "33"]);
    expect(watchedChanges(events, "7", ["call.creation"]).map((c) => c.objectId)).toEqual(["31"]);
    expect(watchedChanges(events, "7", [])).toEqual([]);
    const dispatched: WatchedChange[] = []; const body = JSON.stringify(events.slice(0, 1));
    const res = response(); await handler(dispatched, "7")(request(body, signed(body)), res);
    expect(res.statusCode).toBe(200); expect(dispatched).toEqual([]);
    await handler(dispatched, "7", ["call.creation"])(request(body, signed(body)), response());
    expect(dispatched.map((c) => c.objectId)).toEqual(["31"]);
  });

  it("refuses GET and a missing setup", async () => {
    const res = response(); await handler([])(request("", {}, "GET"), res); expect(res.statusCode).toBe(405);
    const off = createWebhookHandler({ secret: () => undefined, publicUrl: () => BASE, portalId: () => undefined, log: { info() {}, warn() {} }, dispatch: async () => {} });
    const res2 = response(); await off(request("[]", {}), res2); expect(res2.statusCode).toBe(503);
  });
});
describe("automation instructions", () => {
  it("uses event data for both record types and preserves configured instructions", () => {
    expect(automationPrompt()).toContain("hs_call_summary");
    expect(automationPrompt()).toContain("Tasks made from call");
    expect(automationPrompt("  ")).toContain(DEFAULT_FOLLOW_UP_PROMPT);
    const custom = automationPrompt("Make one task only.");
    expect(custom).toContain("payload.objectId");
    expect(custom).toContain("hs_notes");
    expect(custom).toContain("Make one task only.");
    expect(custom).not.toContain(DEFAULT_FOLLOW_UP_PROMPT);
  });
});
