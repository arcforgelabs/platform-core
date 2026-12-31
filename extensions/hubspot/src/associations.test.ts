import { describe, expect, it, vi } from "vitest";
import { createHubSpotClient } from "./client.js";
import { associations, tasks } from "./operations.js";
import { resolveConfig } from "./config.js";
const ok = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
describe("task to deal links", () => {
  const cfg = resolveConfig({ accessToken: "x" });
  it("links an existing task to a deal with the task-to-deal type, not type 1", async () => {
    const f = vi.fn(async () => ok()); const c = createHubSpotClient({ token: "x", fetchImpl: f as any });
    await associations(c, cfg, { action: "create", fromType: "tasks", fromId: "11", toType: "deals", toId: "22" });
    expect(String(f.mock.calls[0][0])).toContain("/crm/objects/2026-09/tasks/11/associations/deals/22");
    // The v4 labelled-link PUT takes a bare JSON array of types; an object body gets HTTP 400.
    expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string)).toEqual([{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 216 }]);
  });
  it("uses HubSpot's default link for pairs with no known type", async () => {
    const f = vi.fn(async () => ok()); const c = createHubSpotClient({ token: "x", fetchImpl: f as any });
    await associations(c, cfg, { action: "create", fromType: "deals", fromId: "22", toType: "tickets", toId: "33" });
    expect(String(f.mock.calls[0][0])).toContain("/crm/objects/2026-09/deals/22/associations/default/tickets/33");
  });
  it("links a new task to contact, company and deal in one create", async () => {
    const f = vi.fn(async () => ok()); const c = createHubSpotClient({ token: "x", fetchImpl: f as any });
    await tasks(c, cfg, { action: "create", subject: "Call back", contactId: "1", companyId: "2", dealId: "3" });
    const body = JSON.parse((f.mock.calls[0][1] as RequestInit).body as string);
    expect(body.associations.map((a: any) => a.types[0].associationTypeId)).toEqual([204, 192, 216]);
  });
  it("keeps a due date given in properties.hs_timestamp", async () => {
    const f = vi.fn(async () => ok()); const c = createHubSpotClient({ token: "x", fetchImpl: f as any });
    await tasks(c, cfg, { action: "create", subject: "Call back", properties: { hs_timestamp: "2026-11-26T06:30:00Z" } });
    expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string).properties.hs_timestamp).toBe("2026-11-26T06:30:00Z");
  });
});
