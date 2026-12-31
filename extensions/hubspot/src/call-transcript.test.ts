import { describe, expect, it } from "vitest";
import { callTranscript } from "./operations.js";
import { HubSpotError } from "./client.js";

describe("hs_call_transcript", () => {
  it("names HubSpot's refusal so a scope or plan limit can be told from a missing transcript", async () => {
    const client: any = {
      request: async (_m: string, path: string) => {
        if (path.startsWith("/crm/objects/2026-09/calls/")) return { properties: { hs_call_transcription_id: "123", hs_call_summary: "Summary" } };
        throw new HubSpotError(403, path, { category: "MISSING_SCOPES", message: "This app hasn't been granted all required scopes" });
      },
    };
    const out = await callTranscript(client, { token: "t" }, { id: "9" });
    expect(out.transcript).toBeNull();
    expect(out.transcriptSource).toContain("HTTP 403: MISSING_SCOPES");
    expect(out.transcriptSource).toContain("hs_call_summary");
  });
  it("adds HubSpot's call recap when the transcript is refused", async () => {
    const paths: string[] = [];
    const client: any = {
      request: async (_m: string, path: string) => {
        paths.push(path);
        if (path.startsWith("/crm/objects/2026-09/calls/")) return { properties: { hs_call_transcription_id: "123" } };
        if (path.startsWith("/notetaker/")) return { summary: { value: "Retaining walls in Eden Hills" }, actionItems: { items: [] } };
        throw new HubSpotError(403, path, {});
      },
    };
    const out: any = await callTranscript(client, { token: "t" }, { id: "9" });
    expect(paths).toContain("/notetaker/2026-09/conversation/recap/0-48/9");
    expect(out.recap.summary.value).toBe("Retaining walls in Eden Hills");
    expect(out.recapSource).toBe("conversation recap API");
  });
  it("reads HubSpot's own transcript through the dated 2026-09 path first", async () => {
    const paths: string[] = [];
    const client: any = {
      request: async (_m: string, path: string) => {
        paths.push(path);
        if (path.startsWith("/crm/objects/2026-09/calls/")) return { properties: { hs_call_transcription_id: "123" } };
        if (path === "/crm/extensions/calling/2026-09/transcripts/123") return { transcriptSource: "HUBSPOT_GENERATED", transcriptUtterances: [{ text: "Hi" }] };
        throw new HubSpotError(404, path, {});
      },
    };
    const out: any = await callTranscript(client, { token: "t" }, { id: "9" });
    expect(out.transcript.transcriptSource).toBe("HUBSPOT_GENERATED");
    expect(out.transcriptSource).toBe("calling transcripts API 2026-09");
    expect(paths).not.toContain("/crm/v3/extensions/calling/transcripts/123");
  });
});
